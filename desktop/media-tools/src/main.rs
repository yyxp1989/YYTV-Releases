mod downloads;
mod inspect;
mod playlist;
mod segment_cache;

use std::{env, io, io::Read, path::Path};

fn main() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    match (args.next().as_deref(), args.next()) {
        (Some(command), Some(directory)) if command == "download-cache" => downloads::serve(
            Path::new(&directory),
            io::stdin().lock(),
            io::stdout().lock(),
        ),
        (Some(command), Some(container)) if command == "inspect" => {
            let mut input = Vec::new();
            io::stdin().take(1_048_577).read_to_end(&mut input)?;
            if input.len() > 1_048_576 {
                return Err(io::Error::other("媒体探测数据过大"));
            }
            serde_json::to_writer(
                io::stdout().lock(),
                &inspect::dimensions(&input, &container.to_string_lossy()),
            )?;
            Ok(())
        }
        (Some(command), None) if command == "playlist" => {
            playlist::parse(io::stdin().lock(), io::stdout().lock())
        }
        _ => Err(io::Error::new(io::ErrorKind::InvalidInput, "未知媒体操作")),
    }
}
