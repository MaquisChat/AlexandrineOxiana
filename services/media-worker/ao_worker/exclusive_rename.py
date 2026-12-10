"""Descriptor-relative atomic rename that refuses an existing destination."""
import ctypes
import errno
import os
import sys


def rename_noreplace(source_fd: int, source: str, destination_fd: int, destination: str) -> None:
    if sys.platform == "darwin":
        symbol, no_replace = "renameatx_np", 0x00000004  # Darwin RENAME_EXCL
    elif sys.platform == "linux":
        symbol, no_replace = "renameat2", 1  # Linux RENAME_NOREPLACE
    else:
        raise OSError(errno.ENOTSUP, "exclusive rename is unavailable")
    libc = ctypes.CDLL(None, use_errno=True)
    rename = getattr(libc, symbol, None)
    if rename is None:
        raise OSError(errno.ENOTSUP, "exclusive rename is unavailable")
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(source_fd, os.fsencode(source), destination_fd, os.fsencode(destination), no_replace) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
