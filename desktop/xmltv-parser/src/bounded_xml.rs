use std::io::{self, BufRead, Read};

pub const OMITTED_FIELD: &[u8] = b"yytv-omitted-xmltv-field";

// Quick XML buffers entire tokens. Truncate oversized leaf tokens before it sees them.
pub struct BoundedXml<R> {
    input: R,
    token: Vec<u8>,
    offset: usize,
    limit: usize,
}

impl<R: BufRead> BoundedXml<R> {
    pub fn new(input: R, limit: usize) -> Self {
        Self {
            input,
            token: Vec::new(),
            offset: 0,
            limit,
        }
    }

    fn take_byte(&mut self) -> io::Result<u8> {
        let mut byte = [0];
        self.input.read_exact(&mut byte)?;
        self.token.push(byte[0]);
        Ok(byte[0])
    }

    fn next_token(&mut self) -> io::Result<()> {
        let mut terminator: &[u8] = b"";
        let mut structural = false;
        if self.input.fill_buf()?.first() == Some(&b'<') {
            self.take_byte()?;
            match self.take_byte()? {
                b'!' => match self.take_byte()? {
                    b'[' => terminator = b"]]>",
                    b'-' => terminator = b"-->",
                    _ => structural = true,
                },
                b'?' => terminator = b"?>",
                _ => structural = true,
            }
        }

        let mut retained = self.token.len();
        let mut suffix = 0;
        let mut quote = None;
        let mut brackets = 0_usize;
        loop {
            let chunk = self.input.fill_buf()?;
            if chunk.is_empty() {
                if structural || !terminator.is_empty() {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "节目单 XML 不完整",
                    ));
                }
                break;
            }
            let boundary = if structural {
                chunk
                    .iter()
                    .position(|&byte| {
                        if let Some(delimiter) = quote {
                            if byte == delimiter {
                                quote = None;
                            }
                        } else {
                            match byte {
                                b'\'' | b'"' => quote = Some(byte),
                                b'[' => brackets += 1,
                                b']' => brackets = brackets.saturating_sub(1),
                                b'>' if brackets == 0 => return true,
                                _ => {}
                            }
                        }
                        false
                    })
                    .map(|i| i + 1)
            } else if terminator.is_empty() {
                chunk.iter().position(|&byte| byte == b'<')
            } else {
                chunk
                    .iter()
                    .position(|&byte| {
                        if byte == terminator[suffix] {
                            suffix += 1;
                        } else if byte == terminator[0] {
                            suffix = (suffix + 1).min(terminator.len() - 1);
                        } else {
                            suffix = 0;
                        }
                        suffix == terminator.len()
                    })
                    .map(|i| i + 1)
            };
            let bytes = boundary.unwrap_or(chunk.len());
            let take = bytes.min(self.limit.saturating_add(1).saturating_sub(retained));
            self.token.extend_from_slice(&chunk[..take]);
            retained += take;
            self.input.consume(bytes);
            if structural && retained > self.limit {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "节目单 XML 标签过长",
                ));
            }
            if boundary.is_some() {
                break;
            }
        }
        if retained > self.limit {
            self.token.clear();
            self.token.extend_from_slice(b"<?");
            self.token.extend_from_slice(OMITTED_FIELD);
            self.token.extend_from_slice(b"?>");
        }
        Ok(())
    }
}

impl<R: BufRead> BufRead for BoundedXml<R> {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        if self.offset == self.token.len() {
            self.token.clear();
            self.offset = 0;
            self.next_token()?;
        }
        Ok(&self.token[self.offset..])
    }

    fn consume(&mut self, amount: usize) {
        self.offset += amount;
    }
}

impl<R: BufRead> Read for BoundedXml<R> {
    fn read(&mut self, target: &mut [u8]) -> io::Result<usize> {
        let read = self.fill_buf()?.read(target)?;
        self.consume(read);
        Ok(read)
    }
}
