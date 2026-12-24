//! Unpacks PSP .chd images while sending them. EmulatorJS builds its PSP core
//! without CHD support, so the browser gets a plain ISO.

use axum::body::{Body, Bytes, HttpBody};
use chd::Chd;
use http_body_util::BodyExt;
use std::{
    fs::File,
    io::{self, BufReader},
    path::Path,
    pin::Pin,
    task::{Context, Poll},
};
use tokio::sync::mpsc;

const SECTOR: usize = 2048;
/// `chdman createcd` stores 2352 bytes and 96 of subcode for every sector. A PSP
/// image has its 2048 bytes of data at the start of that.
const CD_FRAME: usize = 2448;
const CHUNK: usize = 128 * 1024;

pub struct Iso {
    chd: Chd<BufReader<File>>,
    unit: usize,
    pub size: u64,
}

fn invalid(error: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}

pub fn open(path: &Path) -> io::Result<Iso> {
    let chd = Chd::open(BufReader::new(File::open(path)?), None).map_err(invalid)?;
    let header = chd.header();
    let unit = header.unit_bytes() as usize;
    let hunk = header.hunk_size() as usize;
    let sized = matches!(unit, SECTOR | CD_FRAME) && hunk.is_multiple_of(unit);
    if !sized {
        return Err(invalid("not a disc image"));
    }
    let size = header.logical_bytes() / unit as u64 * SECTOR as u64;
    Ok(Iso { chd, unit, size })
}

impl Iso {
    /// Calls `send` with the image, piece by piece, until it returns false.
    fn unpack(mut self, mut send: impl FnMut(Bytes) -> bool) -> io::Result<()> {
        let mut packed = Vec::new();
        let mut hunk = self.chd.get_hunksized_buffer();
        let mut out = Vec::with_capacity(CHUNK + hunk.len());
        let mut left = self.size as usize;
        for i in 0..self.chd.header().hunk_count() {
            self.chd
                .hunk(i)
                .and_then(|mut h| h.read_hunk_in(&mut packed, &mut hunk))
                .map_err(invalid)?;
            for sector in hunk.chunks_exact(self.unit) {
                let take = left.min(SECTOR);
                out.extend_from_slice(&sector[..take]);
                left -= take;
            }
            if out.len() >= CHUNK || left == 0 {
                let full = std::mem::replace(&mut out, Vec::with_capacity(CHUNK + hunk.len()));
                if !send(full.into()) || left == 0 {
                    return Ok(());
                }
            }
        }
        Err(invalid("the image ends too early"))
    }

    pub fn into_body(self) -> Body {
        // Two pieces of read-ahead, so memory use does not depend on the image.
        let (sender, receiver) = mpsc::channel(2);
        tokio::task::spawn_blocking(move || {
            let result = self.unpack(|piece| sender.blocking_send(Ok(piece)).is_ok());
            if let Err(error) = result {
                eprintln!("fplay: {error}");
                let _ = sender.blocking_send(Err(error));
            }
        });
        Body::new(Pieces(receiver).boxed_unsync())
    }
}

struct Pieces(mpsc::Receiver<io::Result<Bytes>>);

impl HttpBody for Pieces {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<io::Result<http_body::Frame<Bytes>>>> {
        self.0
            .poll_recv(cx)
            .map(|piece| piece.map(|p| p.map(http_body::Frame::data)))
    }
}
