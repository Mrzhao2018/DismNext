use crate::request_security::{new_session_token, SESSION_EXCHANGE_PATH};
use anyhow::{ensure, Result};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const LIFETIME: Duration = Duration::from_secs(20);
const MAX_PENDING: usize = 128;
const MAX_URI_BYTES: usize = 8192;

struct Ticket {
    method: String,
    uri: String,
    issued: Instant,
}

#[derive(Default)]
pub(crate) struct WebViewTickets {
    pending: Mutex<HashMap<String, Ticket>>,
}

impl WebViewTickets {
    pub(crate) fn issue(&self, method: &str, uri: &str) -> Result<String> {
        ensure!(matches!(method, "GET" | "POST"), "Invalid WebView method");
        ensure!(
            uri.len() <= MAX_URI_BYTES && uri.bytes().all(|b| b.is_ascii_graphic() && b != b'#'),
            "Invalid WebView request target"
        );
        // Routes are literal. Only the query may contain percent-encoded data.
        let path = uri.split_once('?').map_or(uri, |(path, _)| path);
        ensure!(
            path != SESSION_EXCHANGE_PATH
                && path.strip_prefix("/api/").is_some_and(|route| {
                    route.split('/').all(|part| {
                        !part.is_empty()
                            && part
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                    })
                }),
            "Invalid WebView API path"
        );

        let token = new_session_token()?;
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| anyhow::anyhow!("WebView ticket store unavailable"))?;
        let now = Instant::now();
        pending.retain(|_, ticket| now.duration_since(ticket.issued) < LIFETIME);
        ensure!(
            pending.len() < MAX_PENDING,
            "Too many pending WebView requests"
        );
        pending.insert(
            token.clone(),
            Ticket {
                method: method.to_owned(),
                uri: uri.to_owned(),
                issued: now,
            },
        );
        Ok(token)
    }

    pub(crate) fn take(&self, candidate: Option<&str>, method: &str, uri: &str) -> bool {
        let Some(candidate) = candidate.filter(|value| value.len() == 64) else {
            return false;
        };
        let Ok(mut pending) = self.pending.lock() else {
            return false;
        };
        // Consume even a misdirected ticket. Compare the exact request target,
        // including the original query ordering and escaping.
        pending.remove(candidate).is_some_and(|ticket| {
            ticket.issued.elapsed() < LIFETIME && ticket.method == method && ticket.uri == uri
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_one_request_to_method_and_raw_target() {
        let tickets = WebViewTickets::default();
        let uri = "/api/cleanup/preview?id=foo%2Fbar&lang=zh";
        for (method, target) in [
            ("POST", uri),
            ("GET", "/api/cleanup/preview"),
            ("GET", "/api/cleanup/preview?id=foo/bar&lang=zh"),
            ("GET", "/api/cleanup/preview?lang=zh&id=foo%2Fbar"),
            ("GET", "/api/sysinfo?id=foo%2Fbar&lang=zh"),
        ] {
            let token = tickets.issue("GET", uri).unwrap();
            assert!(!tickets.take(Some(&token), method, target));
            assert!(!tickets.take(Some(&token), "GET", uri));
        }
        let token = tickets.issue("GET", uri).unwrap();
        assert!(!tickets.take(None, "GET", uri));
        assert!(!tickets.take(Some(&new_session_token().unwrap()), "GET", uri));
        assert!(tickets.take(Some(&token), "GET", uri));
        assert!(!tickets.take(Some(&token), "GET", uri));
    }

    #[test]
    fn rejects_non_api_session_and_oversized_targets() {
        let tickets = WebViewTickets::default();
        for target in [
            "/",
            "/api/",
            "/api/session",
            "/api/session?token=abc",
            "/api/../session",
            "/api/%73ession",
            "/api/sysinfo#fragment",
            "/api/sysinfo\r\n",
            "http://localhost/api/sysinfo",
        ] {
            assert!(tickets.issue("POST", target).is_err());
        }
        assert!(tickets.issue("OPTIONS", "/api/sysinfo").is_err());
        let long = format!("/api/cleanup/preview?id={}", "x".repeat(MAX_URI_BYTES));
        assert!(tickets.issue("GET", &long).is_err());
    }

    #[test]
    fn expires_and_reclaims_space_without_evicting_live_tickets() {
        let tickets = WebViewTickets::default();
        let uri = "/api/sysinfo";
        let tokens: Vec<_> = (0..MAX_PENDING)
            .map(|_| tickets.issue("GET", uri).unwrap())
            .collect();
        assert!(tickets.issue("GET", uri).is_err());
        {
            let mut pending = tickets.pending.lock().unwrap();
            for token in &tokens[..2] {
                pending.get_mut(token).unwrap().issued -= LIFETIME;
            }
        }
        assert!(!tickets.take(Some(&tokens[0]), "GET", uri));
        assert!(tickets.issue("GET", uri).is_ok());
        assert!(tickets.issue("GET", uri).is_ok());
        assert!(!tickets.take(Some(&tokens[1]), "GET", uri));
        assert!(tickets.take(Some(&tokens[2]), "GET", uri));
    }

    #[test]
    fn concurrent_redemptions_succeed_once() {
        let tickets = WebViewTickets::default();
        let uri = "/api/scans/start";
        let token = tickets.issue("POST", uri).unwrap();
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            let workers: Vec<_> = (0..8)
                .map(|_| {
                    scope.spawn(|| {
                        start.wait();
                        tickets.take(Some(&token), "POST", uri)
                    })
                })
                .collect();
            let wins = workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .filter(|&ok| ok)
                .count();
            assert_eq!(wins, 1);
        });
    }
}
