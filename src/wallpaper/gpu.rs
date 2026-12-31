//! Desenho pela placa de vídeo: a imagem ou o quadro de vídeo no lugar certo da tela (ajuste à tela + ajuste da pessoa).
use crate::base::transform::Transform;
use windows::{core::{s, Interface, Result, PCSTR}, Win32::{Foundation::{E_FAIL, HMODULE, HWND, RECT}, Graphics::{Direct3D::{Fxc::D3DCompile, *}, Direct3D10::ID3D10Multithread, Direct3D11::*, Dxgi::{Common::*, *}}}};

const SHADER: &str = r"
cbuffer C : register(b0) { float4 rot; float4 at; float4 rect; float4 lim; float4 uvr; float4 cr; float4 cg; float4 cb; float4 sd; };
struct V { float4 p : SV_Position; float2 uv : TEXCOORD0; };
// rot: giro (2x2); at: centro em pixels e tamanho da tela; rect: tamanho da imagem em pixels da tela
V vs(uint i : SV_VertexID) {
  float2 c = float2(i & 1, i >> 1), size = rect.xy;
  V o; o.uv = (c - .5) * (size + 2) / size + .5; // 1 pixel de folga para suavizar a borda
  float2 q = (o.uv - .5) * size + sd.xy, w = float2(dot(rot.xy, q), dot(rot.zw, q)) + at.xy;
  o.p = float4(w.x / at.z * 2 - 1, 1 - w.y / at.w * 2, 0, 1); return o;
}
Texture2DArray a : register(t0); Texture2DArray b : register(t1); SamplerState s : register(s0);
float edge(float2 uv) { float2 e = saturate(min(uv, 1 - uv) * rect.xy + .5); return e.x * e.y; }
float2 at_tex(float2 uv) { float2 q = saturate(uv) - .5; q = float2(dot(uvr.xy, q), dot(uvr.zw, q)) + .5; return clamp(q * rect.zw, lim.xy, lim.zw); }
float4 rgb(V i) : SV_Target { return float4(a.Sample(s, float3(at_tex(i.uv), 0)).rgb * edge(i.uv), 1); }
float4 yuv(V i) : SV_Target { float3 t = float3(at_tex(i.uv), 0); float4 c = float4(a.Sample(s, t).r, b.Sample(s, t).rg, 1);
  float3 o = saturate(float3(dot(cr, c), dot(cg, c), dot(cb, c)));
  // vídeo de definição padrão: as cores primárias da TV antiga (SMPTE 170M) passam para as do monitor
  if (sd.z > 0) { o = o <= .04045 ? o / 12.92 : pow((o + .055) / 1.055, 2.4);
    o = saturate(float3(dot(o, float3(.9395420, .0501813, .0102765)), dot(o, float3(.0177722, .9657929, .0164349)), dot(o, float3(-.0016216, -.0043698, 1.0059914))));
    o = o <= .0031308 ? o * 12.92 : 1.055 * pow(o, 1 / 2.4) - .055; }
  return float4(o * edge(i.uv), 1); }
";

/// Como converter o YUV do vídeo: linhas R, G e B aplicadas a (y, u, v, 1).
pub type Matrix = [[f32; 4]; 3];
pub fn matrix(bt601: bool, full: bool) -> Matrix {
    let (kr, kb) = if bt601 { (0.299, 0.114) } else { (0.2126, 0.0722) };
    let kg = 1.0 - kr - kb;
    let (ys, cs, y0) = if full { (1.0, 1.0, 0.0) } else { (255.0 / 219.0, 255.0 / 224.0, 16.0 / 255.0) };
    let c0 = 128.0 / 255.0;
    let row = |u: f64, v: f64| [ys as f32, (u * cs) as f32, (v * cs) as f32, (-ys * y0 - (u + v) * cs * c0) as f32];
    [row(0.0, 2.0 * (1.0 - kr)), row(-2.0 * (1.0 - kb) * kb / kg, -2.0 * (1.0 - kr) * kr / kg), row(2.0 * (1.0 - kb), 0.0)]
}

/// O que desenhar. `used`: parte útil da textura (vídeo 1080p vem numa textura de 1088 linhas).
#[derive(Clone)]
pub struct Pic { pub planes: [Option<ID3D11ShaderResourceView>; 2], pub yuv: Option<Matrix>, pub tex: (u32, u32), pub used: (u32, u32), /** tamanho como se vê */ pub size: (f64, f64), pub turn: u32, /** cores primárias SMPTE 170M */ pub sd: bool }

#[derive(Clone)]
pub struct Gpu { pub dev: ID3D11Device, pub ctx: ID3D11DeviceContext, vs: ID3D11VertexShader, rgb: ID3D11PixelShader, yuv: ID3D11PixelShader, smooth: ID3D11SamplerState, cb: ID3D11Buffer }
unsafe fn compile(name: PCSTR, target: PCSTR) -> Result<Vec<u8>> {
    let mut o = None;
    D3DCompile(SHADER.as_ptr().cast(), SHADER.len(), None, None, None, name, target, 0, 0, &mut o, None)?;
    let b = o.ok_or(E_FAIL)?;
    Ok(std::slice::from_raw_parts(b.GetBufferPointer().cast::<u8>(), b.GetBufferSize()).to_vec())
}
impl Gpu {
    pub fn new() -> Result<Gpu> {
        unsafe {
            let make = |kind| {
                let (mut d, mut c) = (None, None);
                D3D11CreateDevice(None, kind, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT | if kind == D3D_DRIVER_TYPE_HARDWARE { D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_PREVENT_INTERNAL_THREADING_OPTIMIZATIONS } else { D3D11_CREATE_DEVICE_FLAG(0) }, None, D3D11_SDK_VERSION, Some(&mut d), None, Some(&mut c))?;
                Ok::<_, windows::core::Error>((d.ok_or(E_FAIL)?, c.ok_or(E_FAIL)?))
            };
            let (dev, ctx): (ID3D11Device, ID3D11DeviceContext) = make(D3D_DRIVER_TYPE_HARDWARE).or_else(|_| make(D3D_DRIVER_TYPE_WARP))?;
            let _ = dev.cast::<ID3D10Multithread>()?.SetMultithreadProtected(true); // o decodificador usa o mesmo dispositivo em outra thread
            let (mut vs, mut rgb, mut yuv, mut smooth, mut cb) = (None, None, None, None, None);
            dev.CreateVertexShader(&compile(s!("vs"), s!("vs_5_0"))?, None, Some(&mut vs))?;
            dev.CreatePixelShader(&compile(s!("rgb"), s!("ps_5_0"))?, None, Some(&mut rgb))?;
            dev.CreatePixelShader(&compile(s!("yuv"), s!("ps_5_0"))?, None, Some(&mut yuv))?;
            // a redução pronta logo acima do tamanho pedido, como o Chromium escolhe
            dev.CreateSamplerState(&D3D11_SAMPLER_DESC { Filter: D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT, MipLODBias: -0.4999, AddressU: D3D11_TEXTURE_ADDRESS_CLAMP, AddressV: D3D11_TEXTURE_ADDRESS_CLAMP, AddressW: D3D11_TEXTURE_ADDRESS_CLAMP, MaxLOD: f32::MAX, ..Default::default() }, Some(&mut smooth))?;
            dev.CreateBuffer(&D3D11_BUFFER_DESC { ByteWidth: 144, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() }, None, Some(&mut cb))?;
            Ok(Gpu { dev, ctx, vs: vs.ok_or(E_FAIL)?, rgb: rgb.ok_or(E_FAIL)?, yuv: yuv.ok_or(E_FAIL)?, smooth: smooth.ok_or(E_FAIL)?, cb: cb.ok_or(E_FAIL)? })
        }
    }
    /// Textura BGRA (transparência já multiplicada). `mips`: reduções prontas, para uma imagem maior que a tela não serrilhar.
    pub fn texture(&self, w: u32, h: u32, px: &[u8], mips: bool) -> Result<(ID3D11Texture2D, Pic)> {
        unsafe {
            let (mut t, mut v) = (None, None);
            let d = D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: if mips { 0 } else { 1 }, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT, BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | if mips { D3D11_BIND_RENDER_TARGET.0 } else { 0 }) as u32, CPUAccessFlags: 0, MiscFlags: if mips { D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32 } else { 0 } };
            self.dev.CreateTexture2D(&d, None, Some(&mut t))?;
            let t = t.ok_or(E_FAIL)?;
            let sd = D3D11_SHADER_RESOURCE_VIEW_DESC { Format: d.Format, ViewDimension: D3D11_SRV_DIMENSION_TEXTURE2DARRAY, Anonymous: D3D11_SHADER_RESOURCE_VIEW_DESC_0 { Texture2DArray: D3D11_TEX2D_ARRAY_SRV { MostDetailedMip: 0, MipLevels: u32::MAX, FirstArraySlice: 0, ArraySize: 1 } } };
            self.dev.CreateShaderResourceView(&t, Some(&sd), Some(&mut v))?;
            let p = Pic { planes: [v, None], yuv: None, tex: (w, h), used: (w, h), size: (f64::from(w), f64::from(h)), turn: 0, sd: false };
            self.fill(&t, &p, px);
            Ok((t, p))
        }
    }
    /// Troca o conteúdo de uma textura feita por `texture`.
    pub fn fill(&self, t: &ID3D11Texture2D, p: &Pic, px: &[u8]) {
        unsafe {
            self.ctx.UpdateSubresource(t, 0, None, px.as_ptr().cast(), p.tex.0 * 4, 0);
            let mut d = D3D11_TEXTURE2D_DESC::default();
            t.GetDesc(&mut d);
            if d.MipLevels > 1 { if let Some(v) = &p.planes[0] { self.ctx.GenerateMips(v); } }
        }
    }
    /// Textura NV12 (vinda do decodificador ou nossa) como dois planos.
    pub fn planes(&self, t: &ID3D11Texture2D, slice: u32) -> Result<[Option<ID3D11ShaderResourceView>; 2]> {
        let one = |f| unsafe {
            let sd = D3D11_SHADER_RESOURCE_VIEW_DESC { Format: f, ViewDimension: D3D11_SRV_DIMENSION_TEXTURE2DARRAY, Anonymous: D3D11_SHADER_RESOURCE_VIEW_DESC_0 { Texture2DArray: D3D11_TEX2D_ARRAY_SRV { MostDetailedMip: 0, MipLevels: 1, FirstArraySlice: slice, ArraySize: 1 } } };
            let mut v = None;
            self.dev.CreateShaderResourceView(t, Some(&sd), Some(&mut v)).map(|()| v)
        };
        Ok([one(DXGI_FORMAT_R8_UNORM)?, one(DXGI_FORMAT_R8G8_UNORM)?])
    }
    /// A mesma conta da prévia (CSS): `fit` como object-fit e, por cima, mover, girar e esticar em torno do centro da tela.
    pub fn draw(&self, to: &ID3D11RenderTargetView, w: u32, h: u32, pic: Option<(&Pic, &str, &Transform)>) {
        unsafe {
            self.ctx.ClearRenderTargetView(to, &[0.0, 0.0, 0.0, 1.0]);
            let Some((p, fit, tr)) = pic else { return };
            let (sw, sh) = (f64::from(w), f64::from(h));
            let (x, y) = (sw / p.size.0, sh / p.size.1);
            let (x, y) = match fit { "fill" => (x, y), "contain" => (x.min(y), x.min(y)), _ => (x.max(y), x.max(y)) };
            // como o Chromium: a área da imagem vai para pixels inteiros antes do ajuste da pessoa
            let snap = |len: f64, screen: f64| { let a = (screen - len) / 2.0; let (a, b) = ((a + 0.5).floor(), (a + len + 0.5).floor()); (b - a, (a + b - screen) / 2.0) };
            let ((dw, ox), (dh, oy)) = (snap(p.size.0 * x, sw), snap(p.size.1 * y, sh));
            let size = [(dw * tr.sx) as f32, (dh * tr.sy) as f32];
            let (s, c) = tr.rot.to_radians().sin_cos();
            let (tw, th, uw, uh) = (p.tex.0 as f32, p.tex.1 as f32, p.used.0 as f32, p.used.1 as f32);
            // vídeo gravado de lado: cada ponto da tela lê o ponto correspondente da imagem deitada
            let turn = match p.turn { 90 => [0.0, 1.0, -1.0, 0.0], 180 => [-1.0, 0.0, 0.0, -1.0], 270 => [0.0, -1.0, 1.0, 0.0], _ => [1.0f32, 0.0, 0.0, 1.0] };
            let half = if p.yuv.is_some() { 1.0 } else { 0.5 };
            let m = p.yuv.unwrap_or_default();
            let data: [[f32; 4]; 9] = [[c as f32, -s as f32, s as f32, c as f32], [(sw / 2.0 + tr.x * sw) as f32, (sh / 2.0 + tr.y * sh) as f32, sw as f32, sh as f32], [size[0], size[1], uw / tw, uh / th],
                [half / tw, half / th, (uw - half) / tw, (uh - half) / th], turn, m[0], m[1], m[2], [(ox * tr.sx) as f32, (oy * tr.sy) as f32, f32::from(u8::from(p.sd)), 0.0]];
            self.ctx.UpdateSubresource(&self.cb, 0, None, data.as_ptr().cast(), 0, 0);
            self.ctx.OMSetRenderTargets(Some(&[Some(to.clone())]), None);
            self.ctx.RSSetViewports(Some(&[D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w as f32, Height: h as f32, MinDepth: 0.0, MaxDepth: 1.0 }]));
            self.ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
            self.ctx.VSSetShader(&self.vs, None);
            self.ctx.PSSetShader(if p.yuv.is_some() { &self.yuv } else { &self.rgb }, None);
            self.ctx.VSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
            self.ctx.PSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
            self.ctx.PSSetSamplers(0, Some(&[Some(self.smooth.clone())]));
            self.ctx.PSSetShaderResources(0, Some(&p.planes));
            self.ctx.Draw(4, 0);
            self.ctx.PSSetShaderResources(0, Some(&[None, None])); // solta a textura do decodificador
            self.ctx.OMSetRenderTargets(None, None);
        }
    }
}

/// Saída de uma janela.
pub struct Surface { chain: IDXGISwapChain1, w: u32, h: u32 }
impl Surface {
    pub fn new(g: &Gpu, hwnd: HWND, w: u32, h: u32) -> Result<Surface> {
        unsafe {
            let f: IDXGIFactory2 = g.dev.cast::<IDXGIDevice>()?.GetAdapter()?.GetParent()?;
            let d = DXGI_SWAP_CHAIN_DESC1 { Width: w, Height: h, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT, BufferCount: 2, Scaling: DXGI_SCALING_STRETCH, SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, AlphaMode: DXGI_ALPHA_MODE_IGNORE, ..Default::default() };
            let chain = f.CreateSwapChainForHwnd(&g.dev, hwnd, &d, None, None)?;
            let _ = f.MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER);
            Ok(Surface { chain, w, h })
        }
    }
    /// Err: a placa de vídeo reiniciou ou foi trocada; tudo precisa ser recriado.
    pub fn show(&self, g: &Gpu, pic: Option<(&Pic, &str, &Transform)>) -> Result<()> {
        unsafe {
            let t: ID3D11Texture2D = self.chain.GetBuffer(0)?;
            let mut v = None;
            g.dev.CreateRenderTargetView(&t, None, Some(&mut v))?;
            g.draw(&v.ok_or(E_FAIL)?, self.w, self.h, pic);
            self.chain.Present(0, DXGI_PRESENT(0)).ok()
        }
    }
}
/// Desenha fora da tela e devolve os pixels BGRA (só os testes usam).
pub fn picture(g: &Gpu, w: u32, h: u32, pic: Option<(&Pic, &str, &Transform)>) -> Result<Vec<u8>> {
    unsafe {
        let mut d = D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32, CPUAccessFlags: 0, MiscFlags: 0 };
        let (mut t, mut st, mut v) = (None, None, None);
        g.dev.CreateTexture2D(&d, None, Some(&mut t))?;
        (d.Usage, d.BindFlags, d.CPUAccessFlags) = (D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32);
        g.dev.CreateTexture2D(&d, None, Some(&mut st))?;
        let (t, st) = (t.ok_or(E_FAIL)?, st.ok_or(E_FAIL)?);
        g.dev.CreateRenderTargetView(&t, None, Some(&mut v))?;
        g.draw(&v.ok_or(E_FAIL)?, w, h, pic);
        g.ctx.CopyResource(&st, &t);
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        g.ctx.Map(&st, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
        let out = (0..h as usize).flat_map(|y| std::slice::from_raw_parts(m.pData.cast::<u8>().add(y * m.RowPitch as usize), w as usize * 4).to_vec()).collect();
        g.ctx.Unmap(&st, 0);
        Ok(out)
    }
}
pub fn width(r: &RECT) -> u32 { (r.right - r.left) as u32 }
pub fn height(r: &RECT) -> u32 { (r.bottom - r.top) as u32 }
