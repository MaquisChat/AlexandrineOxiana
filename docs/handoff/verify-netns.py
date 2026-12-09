"""Run a command inside an empty network namespace (`unshare -n /usr/bin/python3 -I verify-netns.py CMD...`) with only the
loopback interface brought up, so local listeners work and nothing can leave the machine."""
import fcntl
import os
import socket
import struct
import sys

SIOCGIFFLAGS, SIOCSIFFLAGS, IFF_UP = 0x8913, 0x8914, 0x1
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
flags = struct.unpack("16sH14s", fcntl.ioctl(s, SIOCGIFFLAGS, struct.pack("16sH14s", b"lo", 0, b"\0" * 14)))[1]
fcntl.ioctl(s, SIOCSIFFLAGS, struct.pack("16sH14s", b"lo", flags | IFF_UP, b"\0" * 14))
s.close()
try:
    socket.create_connection(("8.8.8.8", 53), timeout=2).close()
    sys.exit("verify-netns: the outside network is reachable; refusing to run")
except OSError as e:
    print(f"verify-netns: loopback up; outside unreachable ({e})", file=sys.stderr, flush=True)
os.execvp(sys.argv[1], sys.argv[1:])
