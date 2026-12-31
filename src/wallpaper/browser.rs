//! Reserva: a página original do papel de parede no WebView2, para o que o Windows não decodifica sozinho (WebP e PNG
//! animados, WebM, HDR). Nenhum formato do app original fica de fora.
use super::{gpu, player::What};
use crate::base::files;
use serde_json::json;
use std::{cell::RefCell, path::Path, rc::Rc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{core::{HSTRING, PCWSTR, PWSTR}, Win32::{Foundation::{E_FAIL, HWND, RECT}, System::Com::CoTaskMemFree}};

const BRIDGE: &str = "(()=>{const v=chrome.webview,on={};v.addEventListener('message',e=>{const[k,x]=e.data;on[k]?.(x)});window.wallpaper={onPause:f=>{on.pause=f},onTransform:f=>{on.transform=f},size(){},ready:()=>v.postMessage('ready')}})()";
pub struct Browser { ctrl: ICoreWebView2Controller, web: ICoreWebView2 }
fn query(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
impl Browser {
    pub fn open(h: HWND, r: &RECT, root: &Path, data: &Path, what: &What, tr: &str, ready: impl Fn() + 'static) -> std::result::Result<Browser, Error> {
        unsafe {
            let opts = CoreWebView2EnvironmentOptions::default();
            opts.set_additional_browser_arguments("--allow-file-access-from-files --autoplay-policy=no-user-gesture-required --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-background-timer-throttling --disable-renderer-backgrounding".into());
            let (data, slot) = (HSTRING::from(data.join("WebView2").as_path()), Rc::new(RefCell::new(None)));
            let s = slot.clone();
            CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
                Box::new(move |h| { let o: ICoreWebView2EnvironmentOptions = opts.into(); CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &data, &o, &h).map_err(Error::WindowsError) }),
                Box::new(move |e, env| { e?; *s.borrow_mut() = env; Ok(()) }))?;
            let env: ICoreWebView2Environment = slot.take().ok_or_else(|| windows::core::Error::from(E_FAIL))?;
            let slot = Rc::new(RefCell::new(None));
            let s = slot.clone();
            CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(Box::new(move |d| env.CreateCoreWebView2Controller(h, &d).map_err(Error::WindowsError)), Box::new(move |e, c| { e?; *s.borrow_mut() = c; Ok(()) }))?;
            let ctrl: ICoreWebView2Controller = slot.take().ok_or_else(|| windows::core::Error::from(E_FAIL))?;
            let web = ctrl.CoreWebView2()?;
            if let Ok(c) = windows::core::Interface::cast::<ICoreWebView2Controller2>(&ctrl) { c.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: 0, G: 0, B: 0 })?; }
            ctrl.SetBounds(RECT { left: 0, top: 0, right: gpu::width(r) as i32, bottom: gpu::height(r) as i32 })?;
            ctrl.SetIsVisible(true)?;
            let mut t = 0i64;
            web.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |_, a| {
                if let Some(a) = a { let mut p = PWSTR::null(); a.TryGetWebMessageAsString(&mut p)?; if p.to_string().is_ok_and(|s| s == "ready") { ready(); } CoTaskMemFree(Some(p.0 as _)); }
                Ok(())
            })), &mut t)?;
            let v = web.clone();
            AddScriptToExecuteOnDocumentCreatedCompletedHandler::wait_for_async_operation(Box::new(move |h| v.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(BRIDGE), &h).map_err(Error::WindowsError)), Box::new(|e, _| { e?; Ok(()) }))?;
            let page = files::file_url(&root.join("src").join("wallpaper").join("wallpaper.html"));
            web.Navigate(&HSTRING::from(format!("{page}?src={}&video={}&fit={}&tr={}", query(&files::file_url(&what.file)), if what.video { "1" } else { "" }, what.fit, query(tr))))?;
            Ok(Browser { ctrl, web })
        }
    }
    fn send(&self, k: &str, v: serde_json::Value) { unsafe { let _ = self.web.PostWebMessageAsJson(&HSTRING::from(json!([k, v]).to_string())); } }
    pub fn pause(&self, on: bool) { self.send("pause", on.into()); }
    pub fn transform(&self, raw: &str) { self.send("transform", raw.into()); }
}
impl Drop for Browser { fn drop(&mut self) { unsafe { let _ = self.ctrl.Close(); } } }
