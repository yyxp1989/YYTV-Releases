use std::env;
use std::fs::File;
use std::io;
use std::os::fd::FromRawFd;
use std::process::{Command, Stdio};

fn remux() -> io::Result<()> {
    let ffmpeg = env::args_os()
        .nth(1)
        .ok_or_else(|| io::Error::other("缺少媒体工具"))?;
    // Electron opens the user-selected temporary file exclusively and passes it as FD 3.
    let output = unsafe { File::from_raw_fd(3) };
    let mut child = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-abort_on",
            "empty_output",
            "-fflags",
            "+genpts",
            "-protocol_whitelist",
            "pipe",
            "-f",
            "mpegts",
            "-i",
            "pipe:0",
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c",
            "copy",
            "-f",
            "mp4",
            "-fd",
            "1",
            "fd:",
        ])
        .stdin(Stdio::inherit())
        .stdout(Stdio::from(output.try_clone()?))
        .spawn()?;

    if !child.wait()?.success() || output.metadata()?.len() == 0 {
        return Err(io::Error::other("无法将分片封装为 MP4"));
    }
    output.sync_all()
}

fn main() {
    if let Err(error) = remux() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
