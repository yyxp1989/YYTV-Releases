use hmac::{Hmac, Mac};
use hyper::HeaderMap;
use scrypt::{scrypt, Params};
use serde::Deserialize;
use sha2::Sha256;
use std::{
    collections::HashMap,
    net::Ipv4Addr,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

type Signature = Hmac<Sha256>;
const COOKIE: &str = "yytv_lan_session";
const TTL_MS: u64 = 30 * 86_400_000;

#[derive(Deserialize)]
pub struct Password {
    salt: String,
    digest: String,
}

pub struct Auth {
    secret: String,
    password: Option<Password>,
    attempts: Mutex<HashMap<Ipv4Addr, (Instant, u8)>>,
    active: Arc<Semaphore>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Auth {
    pub fn new(secret: String, password: Option<Password>) -> Self {
        Self {
            secret,
            password,
            attempts: Mutex::default(),
            active: Arc::new(Semaphore::new(2)),
        }
    }

    fn signature(&self, expiry: &str) -> Signature {
        // Existing versions used the stored hex text, rather than decoded bytes, as the key.
        let mut mac =
            Signature::new_from_slice(self.secret.as_bytes()).expect("HMAC accepts any key size");
        mac.update(expiry.as_bytes());
        mac
    }

    pub fn accepts(&self, headers: &HeaderMap) -> bool {
        if self.password.is_none() {
            return true;
        }
        let value = headers
            .get_all("cookie")
            .iter()
            .filter_map(|header| header.to_str().ok())
            .flat_map(|header| header.split(';'))
            .find_map(|pair| pair.trim().strip_prefix("yytv_lan_session="));
        let Some((expiry, signature)) = value.and_then(|value| value.split_once('.')) else {
            return false;
        };
        if expiry.len() != 13
            || !expiry.bytes().all(|b| b.is_ascii_digit())
            || signature.len() != 64
            || !signature
                .bytes()
                .all(|b| matches!(b,b'0'..=b'9' | b'a'..=b'f'))
        {
            return false;
        }
        let now = now_ms();
        let Ok(time) = expiry.parse::<u64>() else {
            return false;
        };
        if time <= now || time > now + TTL_MS {
            return false;
        }
        let mut bytes = [0; 32];
        hex::decode_to_slice(signature, &mut bytes).is_ok()
            && self.signature(expiry).verify_slice(&bytes).is_ok()
    }

    pub fn cookie(&self, clear: bool) -> String {
        if clear {
            return format!("{COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
        }
        let expiry = (now_ms() + TTL_MS).to_string();
        let signature = hex::encode(self.signature(&expiry).finalize().into_bytes());
        format!(
            "{COOKIE}={expiry}.{signature}; HttpOnly; SameSite=Lax; Path=/; Max-Age={}",
            TTL_MS / 1000
        )
    }

    pub fn attempt(&self, peer: Ipv4Addr) -> Option<OwnedSemaphorePermit> {
        let now = Instant::now();
        let mut attempts = self.attempts.lock().unwrap();
        attempts.retain(|_, (until, _)| *until > now);
        if attempts.len() >= 2048 && !attempts.contains_key(&peer) {
            return None;
        }
        let (_, count) = attempts
            .entry(peer)
            .or_insert((now + Duration::from_secs(600), 0));
        *count = count.saturating_add(1);
        if *count > 10 {
            return None;
        }
        self.active.clone().try_acquire_owned().ok()
    }

    pub async fn check(
        &self,
        peer: Ipv4Addr,
        password: String,
        slot: OwnedSemaphorePermit,
    ) -> bool {
        let valid = self
            .password
            .as_ref()
            .map(|stored| (stored.salt.clone(), stored.digest.clone()));
        let result = match valid {
            None => true,
            Some((salt, digest)) => {
                // Keep the work permit until blocking scrypt has finished, even if the client leaves.
                tokio::task::spawn_blocking(move || {
                    let _slot = slot;
                    verify(&password, &salt, &digest)
                })
                .await
                .unwrap_or(false)
            }
        };
        if result {
            self.attempts.lock().unwrap().remove(&peer);
        }
        result
    }
}

fn verify(password: &str, salt: &str, expected: &str) -> bool {
    let mut digest = [0_u8; 64];
    let mut wanted = [0_u8; 64];
    let Ok(params) = Params::new(14, 8, 1, 64) else {
        return false;
    };
    if hex::decode_to_slice(expected, &mut wanted).is_err()
        || scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut digest).is_err()
    {
        return false;
    }
    bool::from(digest.ct_eq(&wanted))
}
