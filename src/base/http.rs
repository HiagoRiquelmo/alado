//! HTTP pelo WinHTTP do Windows, sem proxy (o app fala direto, como antes).
use std::{ffi::c_void, sync::mpsc::channel, time::Duration};
use windows::{core::{w, HSTRING, PCWSTR, PWSTR}, Win32::Networking::WinHttp::*};

struct Handle(*mut c_void);
impl Drop for Handle { fn drop(&mut self) { if !self.0.is_null() { unsafe { let _ = WinHttpCloseHandle(self.0); } } } }
impl Handle { fn new(h: *mut c_void) -> Result<Self, String> { if h.is_null() { Err(FAILED.into()) } else { Ok(Self(h)) } } }
const FAILED: &str = "fetch failed"; // textos do fetch
const TIMEOUT: &str = "The operation was aborted due to timeout";

fn post(url: &str, body: &[u8], timeout: Duration) -> Result<u16, String> {
    unsafe {
        let wide: Vec<u16> = url.encode_utf16().collect();
        let mut u = URL_COMPONENTS { dwStructSize: size_of::<URL_COMPONENTS>() as u32, dwHostNameLength: u32::MAX, dwUrlPathLength: u32::MAX, ..Default::default() };
        WinHttpCrackUrl(&wide, 0, &mut u).map_err(|_| FAILED)?;
        let part = |p: PWSTR, n: u32| HSTRING::from_wide(std::slice::from_raw_parts(p.0, n as usize));
        let (host, path) = (part(u.lpszHostName, u.dwHostNameLength), part(u.lpszUrlPath, u.dwUrlPathLength));
        let ms = timeout.as_millis() as i32;
        let session = Handle::new(WinHttpOpen(w!("node"), WINHTTP_ACCESS_TYPE_NO_PROXY, PCWSTR::null(), PCWSTR::null(), 0))?;
        WinHttpSetTimeouts(session.0, ms, ms, ms, ms).map_err(|_| FAILED)?;
        let connection = Handle::new(WinHttpConnect(session.0, &host, u.nPort, 0))?;
        let flags = if u.nScheme == WINHTTP_INTERNET_SCHEME_HTTPS { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
        let request = Handle::new(WinHttpOpenRequest(connection.0, w!("POST"), &path, PCWSTR::null(), PCWSTR::null(), std::ptr::null(), flags))?;
        let headers: Vec<u16> = "Content-Type: application/json\r\nAccept: */*".encode_utf16().collect();
        WinHttpSendRequest(request.0, Some(&headers), Some(body.as_ptr().cast()), body.len() as u32, body.len() as u32, 0).map_err(|_| FAILED)?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut()).map_err(|_| FAILED)?;
        let (mut status, mut size) = (0u32, 4u32);
        WinHttpQueryHeaders(request.0, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, PCWSTR::null(), Some((&raw mut status).cast()), &mut size, std::ptr::null_mut()).map_err(|_| FAILED)?;
        Ok(status as u16)
    }
}
/// POST de JSON: o código da resposta. `timeout` vale para o pedido inteiro.
pub fn post_json(url: &str, body: String, timeout: Duration) -> Result<u16, String> {
    let (tx, rx) = channel();
    let url = url.to_string();
    std::thread::spawn(move || { let _ = tx.send(post(&url, body.as_bytes(), timeout)); });
    rx.recv_timeout(timeout).unwrap_or_else(|_| Err(TIMEOUT.into()))
}

pub struct Response { pub status: u16, pub length: Option<u64>, pub body: Vec<u8> }
impl Response { pub fn ok(&self) -> bool { (200..300).contains(&self.status) } }
/// Nome do erro como o Chromium o mostra.
fn net_error(e: &windows::core::Error) -> String {
    let name = match e.code().0 as u32 & 0xffff {
        12002 => "ERR_TIMED_OUT", 12005 | 12006 => "ERR_INVALID_URL", 12007 => "ERR_NAME_NOT_RESOLVED", 12029 => "ERR_CONNECTION_REFUSED", 12030 => "ERR_CONNECTION_RESET",
        12037 => "ERR_CERT_DATE_INVALID", 12038 => "ERR_CERT_COMMON_NAME_INVALID", 12045 => "ERR_CERT_AUTHORITY_INVALID", 12175 => "ERR_CERT_INVALID", 12156 => "ERR_TOO_MANY_REDIRECTS", _ => "ERR_FAILED",
    };
    format!("net::{name}")
}
/// `max`: não lê além disso (quem chama confere e avisa).
fn read(url: &str, accept: Option<&str>, max: usize, timeout: Duration) -> Result<Response, String> {
    unsafe {
        let err = |e: windows::core::Error| net_error(&e);
        let wide: Vec<u16> = url.encode_utf16().collect();
        let mut u = URL_COMPONENTS { dwStructSize: size_of::<URL_COMPONENTS>() as u32, dwHostNameLength: u32::MAX, dwUrlPathLength: u32::MAX, dwExtraInfoLength: u32::MAX, ..Default::default() };
        WinHttpCrackUrl(&wide, 0, &mut u).map_err(err)?;
        let host = HSTRING::from_wide(std::slice::from_raw_parts(u.lpszHostName.0, u.dwHostNameLength as usize));
        let full = String::from_utf16_lossy(std::slice::from_raw_parts(u.lpszUrlPath.0, (u.dwUrlPathLength + u.dwExtraInfoLength) as usize));
        let path = HSTRING::from(full.split('#').next().unwrap_or("/"));
        let ms = timeout.as_millis() as i32;
        let session = Handle::new(WinHttpOpen(w!("Alado"), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, PCWSTR::null(), PCWSTR::null(), 0))?; // o proxy do Windows, como o Chromium
        WinHttpSetTimeouts(session.0, ms, ms, ms, ms).map_err(err)?;
        let _ = WinHttpSetOption(Some(session.0), WINHTTP_OPTION_CONNECT_RETRIES, Some(&1u32.to_ne_bytes())); // o Chromium também não insiste
        let zip = (WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE).to_ne_bytes();
        let _ = WinHttpSetOption(Some(session.0), WINHTTP_OPTION_DECOMPRESSION, Some(&zip));
        let connection = Handle::new(WinHttpConnect(session.0, &host, u.nPort, 0))?;
        let flags = if u.nScheme == WINHTTP_INTERNET_SCHEME_HTTPS { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
        let request = Handle::new(WinHttpOpenRequest(connection.0, w!("GET"), &path, PCWSTR::null(), PCWSTR::null(), std::ptr::null(), flags))?;
        let headers: Vec<u16> = format!("Accept: {}", accept.unwrap_or("*/*")).encode_utf16().collect();
        WinHttpSendRequest(request.0, Some(&headers), None, 0, 0, 0).map_err(err)?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut()).map_err(err)?;
        let number = |what: u32| { let (mut v, mut n) = (0u32, 4u32); WinHttpQueryHeaders(request.0, what | WINHTTP_QUERY_FLAG_NUMBER, PCWSTR::null(), Some((&raw mut v).cast()), &mut n, std::ptr::null_mut()).ok().map(|()| v) };
        let mut r = Response { status: number(WINHTTP_QUERY_STATUS_CODE).unwrap_or(0) as u16, length: number(WINHTTP_QUERY_CONTENT_LENGTH).map(u64::from), body: vec![] };
        if r.length.is_some_and(|n| n > max as u64) { return Ok(r); }
        let mut buf = vec![0u8; 64 * 1024];
        while r.body.len() <= max {
            let mut n = 0u32;
            WinHttpReadData(request.0, buf.as_mut_ptr().cast(), buf.len() as u32, &mut n).map_err(err)?;
            if n == 0 { break; }
            r.body.extend_from_slice(&buf[..n as usize]);
        }
        Ok(r)
    }
}
/// GET com redirecionamento e o proxy do Windows. `timeout` vale para o pedido inteiro, inclusive o conteúdo.
pub fn get(url: &str, accept: Option<&str>, max: usize, timeout: Duration) -> Result<Response, String> {
    let (tx, rx) = channel();
    let (url, accept) = (url.to_string(), accept.map(String::from));
    std::thread::spawn(move || { let _ = tx.send(read(&url, accept.as_deref(), max, timeout)); });
    match rx.recv_timeout(timeout) { Ok(Err(e)) if e == "net::ERR_TIMED_OUT" => Err(TIMEOUT.into()), Ok(r) => r, Err(_) => Err(TIMEOUT.into()) }
}
