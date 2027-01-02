//! Windows full-duplex pipe operations for the dedicated Firefox transport.
//! Synchronous handles serialize I/O even when duplicated into other threads.
//! Each overlapped operation owns its event until completion; all clones of
//! a duplex stream share one handle and a short submission/cancellation lock.

use std::fs::File;
use std::io::{self, Read, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use windows_sys::Win32::Foundation::{
    ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, HANDLE, WAIT_TIMEOUT,
};
use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
use windows_sys::Win32::System::IO::{
    CancelIoEx, GetOverlappedResult, GetOverlappedResultEx, OVERLAPPED,
};
use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, DisconnectNamedPipe};
use windows_sys::Win32::System::Threading::CreateEventW;

struct Operation {
    state: OVERLAPPED,
    _event: OwnedHandle,
}

impl Operation {
    fn new() -> io::Result<Self> {
        // SAFETY: NULL attributes and name create a private manual-reset event.
        let event = unsafe { CreateEventW(null(), 1, 0, null()) };
        if event.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the newly created handle is owned by this operation.
        let owned = unsafe { OwnedHandle::from_raw_handle(event as _) };
        // SAFETY: OVERLAPPED is a Win32 C struct of integer and pointer fields;
        // zero initialization is required for unused offsets and status fields.
        let mut state: OVERLAPPED = unsafe { std::mem::zeroed() };
        state.hEvent = event;
        Ok(Self { state, _event: owned })
    }

    // Called only after submission, using the same handle and OVERLAPPED.
    fn finish(&mut self, file: &File) -> io::Result<usize> {
        let mut bytes = 0;
        // SAFETY: the operation and its buffer stay alive until the wait ends.
        let ok = unsafe {
            GetOverlappedResult(file.as_raw_handle() as _, &mut self.state, &mut bytes, 1)
        };
        if ok == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(bytes as usize)
        }
    }
}

/// Accept with a bounded wait so dropping the server cannot strand an accept.
/// The pending connect is always drained before its OVERLAPPED is dropped.
pub(super) fn accept(file: &File, stop: &AtomicBool) -> io::Result<()> {
    let mut op = Operation::new()?;
    let handle = file.as_raw_handle() as HANDLE;
    // SAFETY: valid overlapped pipe, with a live event and operation.
    if unsafe { ConnectNamedPipe(handle, &mut op.state) } != 0 {
        return Ok(());
    }
    let err = io::Error::last_os_error();
    match err.raw_os_error() {
        Some(code) if code == ERROR_PIPE_CONNECTED as i32 => return Ok(()),
        Some(code) if code == ERROR_IO_PENDING as i32 => {}
        _ => return Err(err),
    }
    loop {
        if stop.load(Ordering::SeqCst) {
            // SAFETY: this operation is still alive; cancellation may race
            // completion, so wait for its final result in either case.
            unsafe { CancelIoEx(handle, &op.state) };
            let _ = op.finish(file);
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "server stopped",
            ));
        }
        let mut bytes = 0;
        // SAFETY: same live handle, operation and event as at submission.
        let ok = unsafe { GetOverlappedResultEx(handle, &mut op.state, &mut bytes, 100, 0) };
        if ok != 0 {
            return Ok(());
        }
        let err = io::Error::last_os_error();
        if err.raw_os_error() != Some(WAIT_TIMEOUT as i32) {
            // Ensure no operation survives this scope even on an unexpected
            // wait failure. Cancellation of a completed operation is harmless.
            unsafe { CancelIoEx(handle, &op.state) };
            let _ = op.finish(file);
            return Err(err);
        }
    }
}

pub(super) struct DuplexPipe {
    file: File,
    closed: Mutex<bool>,
}

impl DuplexPipe {
    fn io(&self, submit: impl FnOnce(HANDLE, *mut OVERLAPPED) -> i32) -> io::Result<usize> {
        let mut op = Operation::new()?;
        {
            // Serialize only submission with disconnect, never the I/O wait.
            let closed = self.closed.lock().unwrap_or_else(|e| e.into_inner());
            if *closed {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
            }
            if submit(self.file.as_raw_handle() as _, &mut op.state) == 0 {
                let err = io::Error::last_os_error();
                if err.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                    return Err(err);
                }
            }
        }
        // The caller's buffer remains borrowed until completion (including cancellation).
        op.finish(&self.file)
    }

    fn disconnect_server(&self) {
        let mut closed = self.closed.lock().unwrap_or_else(|e| e.into_inner());
        if !*closed {
            *closed = true;
            // SAFETY: all outstanding requests use this exact live server
            // handle. The submission lock prevents requests after cancellation.
            // Each submitting thread waits for completion before freeing its buffer.
            unsafe {
                CancelIoEx(self.file.as_raw_handle() as _, null());
                DisconnectNamedPipe(self.file.as_raw_handle() as _);
            }
        }
    }
}

pub(super) enum WindowsStream {
    Sync(File),
    Duplex(Arc<DuplexPipe>),
}

impl WindowsStream {
    pub(super) fn new(file: File, duplex: bool) -> Self {
        if duplex {
            Self::Duplex(Arc::new(DuplexPipe {
                file,
                closed: Mutex::new(false),
            }))
        } else {
            Self::Sync(file)
        }
    }

    pub(super) fn try_clone(&self) -> io::Result<Self> {
        match self {
            Self::Sync(file) => Ok(Self::Sync(file.try_clone()?)),
            Self::Duplex(pipe) => Ok(Self::Duplex(Arc::clone(pipe))),
        }
    }

    pub(super) fn disconnect_server(&self) {
        match self {
            Self::Sync(file) => {
                // SAFETY: this live handle belongs to the server pipe instance.
                unsafe { DisconnectNamedPipe(file.as_raw_handle() as _) };
            }
            Self::Duplex(pipe) => pipe.disconnect_server(),
        }
    }
}

impl Read for WindowsStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Sync(file) => file.read(buf),
            Self::Duplex(pipe) => {
                if buf.is_empty() {
                    return Ok(0);
                }
                let len = buf.len().min(u32::MAX as usize) as u32;
                pipe.io(|handle, op| {
                    // SAFETY: the buffer and operation remain live until io returns.
                    unsafe { ReadFile(handle, buf.as_mut_ptr().cast(), len, null_mut(), op) }
                })
            }
        }
    }
}

impl Write for WindowsStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            Self::Sync(file) => file.write(buf),
            Self::Duplex(pipe) => {
                if buf.is_empty() {
                    return Ok(0);
                }
                let len = buf.len().min(u32::MAX as usize) as u32;
                pipe.io(|handle, op| {
                    // SAFETY: the buffer and operation remain live until io returns.
                    unsafe { WriteFile(handle, buf.as_ptr().cast(), len, null_mut(), op) }
                })
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Sync(file) => file.flush(),
            // Writes already wait for completion. FlushFileBuffers would wait
            // for the remote reader and could stall connection cancellation.
            Self::Duplex(_) => Ok(()),
        }
    }
}
