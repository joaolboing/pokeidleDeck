//! O que o Tauri/wry não expõe do WebKitGTK (Linux). Mesma interface do `webkit.rs` do macOS e do `webview2.rs`.
//!
//! Cada conta tem a própria pasta de dados do WebKitGTK (o wry cria um `WebsiteDataManager` por pasta),
//! como o perfil de cada conta no original; o jogo e as lives da conta dividem a mesma pasta (e o mesmo
//! login da Twitch/Kick). Tudo o que toca o WebKitGTK roda na main thread, dentro de `with_webview`.

use crate::page::Page;
use javascriptcore::ValueExt;
use std::{cell::RefCell, path::PathBuf, rc::Rc, time::Duration};
use tauri::{AppHandle, Manager, Runtime, Webview, WebviewBuilder, Window};
use tokio::sync::oneshot;
use uuid::Uuid;
use webkit2gtk::{gio::Cancellable, CookieManagerExt, WebViewExt, WebsiteDataManagerExt};

fn store_dir(app: &AppHandle, id: Uuid) -> PathBuf {
    crate::deck::data_dir(app).join("WebKitGTK").join(id.simple().to_string())
}

/// A pasta de dados da conta (ou uma sessão anônima, sem `store`). A identificação do navegador fica a do
/// WebKitGTK (Safari no Linux), sem troca; o autoplay já vem liberado pelo wry.
pub fn prepare<R: Runtime>(app: &AppHandle, builder: WebviewBuilder<R>, store: Option<Uuid>, _page: Page) -> WebviewBuilder<R> {
    match store {
        Some(id) => builder.data_directory(store_dir(app, id)),
        None => builder.incognito(true),
    }
}

/// Nome do `GtkOverlay` que guarda as webviews de uma janela.
const OVERLAY: &str = "deck-overlay";

/// No Linux o wry empacota cada webview no `GtkBox` vertical da janela (`pack_start` com expand) e o
/// `set_bounds` não faz nada, então as webviews dividiriam a altura em partes iguais. Aqui a webview vai
/// para um `GtkOverlay` (um por janela, abaixo da barra de menus) e fica no retângulo pedido, em pixels
/// lógicos relativos ao canto do overlay, que é logo abaixo da barra de menus. O overlay não conta as
/// webviews filhas no tamanho mínimo da janela (um `GtkFixed` contaria e impediria encolher a janela); a
/// ordem de empilhamento é a ordem do primeiro `place`. O wry destrói o widget no `Drop` e o GTK o tira do
/// overlay, como tiraria do `GtkBox`. Pode ser chamado de qualquer thread.
pub fn place(webview: &Webview, x: f64, y: f64, w: f64, h: f64) {
    let (x, y, w, h) = (x.round() as i32, y.round() as i32, w.round().max(0.0) as i32, h.round().max(0.0) as i32);
    let _ = webview.with_webview(move |platform| {
        use gtk::prelude::*;
        let view = platform.inner();
        let widget: &gtk::Widget = view.upcast_ref();
        let Some(parent) = widget.parent() else { return };
        if parent.downcast_ref::<gtk::Overlay>().is_none() {
            // Primeira vez: o pai é o `GtkBox` da janela.
            let Ok(vbox) = parent.downcast::<gtk::Box>() else { return };
            let overlay = vbox
                .children()
                .into_iter()
                .find_map(|c| c.downcast::<gtk::Overlay>().ok().filter(|o| o.widget_name() == OVERLAY))
                .unwrap_or_else(|| {
                    let overlay = gtk::Overlay::new();
                    overlay.set_widget_name(OVERLAY);
                    vbox.pack_start(&overlay, true, true, 0);
                    overlay.show();
                    overlay
                });
            let keep = widget.clone();
            vbox.remove(&keep);
            overlay.add_overlay(&keep);
        }
        widget.set_halign(gtk::Align::Start);
        widget.set_valign(gtk::Align::Start);
        widget.set_margin_start(x);
        widget.set_margin_top(y);
        widget.set_size_request(w, h);
        widget.queue_resize();
    });
}

/// Altura da barra de menus do GTK, que fica no topo da janela e empurra o conteúdo para baixo (o
/// `inner_size` da janela a inclui). 0 sem barra de menus.
pub fn menu_height(window: &Window) -> f64 {
    use gtk::prelude::*;
    let Ok(vbox) = window.default_vbox() else { return 0.0 };
    vbox.children()
        .into_iter()
        .find_map(|c| c.downcast::<gtk::MenuBar>().ok())
        .filter(|m| m.is_visible())
        .map_or(0.0, |m| m.preferred_height().1 as f64)
}

/// Depois de criada: nada a ajustar no WebKitGTK (sem bloqueio de anúncios nem oclusão para tratar).
pub fn attach(_webview: &Webview, _page: Page) {}

/// Roda `script` como corpo de uma função async na página e devolve o valor resolvido em JSON
/// (`webkit_web_view_call_async_javascript_function`, que espera a promessa).
pub async fn call_async(webview: &Webview, script: &str, timeout: Duration) -> Result<String, String> {
    let body = crate::page::async_body(script);
    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    webview
        .with_webview(move |platform| {
            platform.inner().call_async_javascript_function(&body, None, None, None, None::<&Cancellable>, move |result| {
                let _ = tx.send(match result {
                    Ok(value) if value.is_string() => Ok(value.to_str().to_string()),
                    Ok(_) => Ok("null".to_owned()),
                    Err(err) => Err(err.message().to_owned()),
                });
            });
        })
        .map_err(|e| e.to_string())?;
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("a página fechou antes de responder".into()),
        Err(_) => Err("a página não respondeu a tempo".into()),
    }
}

/// No WebKitGTK a página fecha junto com a webview (o wry destrói o widget no `Drop`).
pub fn close_page(_webview: &Webview) {}

/// A pasta da conta só sai com o navegador dela fechado: fica para o próximo início.
pub async fn wipe_data_store(_app: &AppHandle, _id: Uuid) -> Result<(), String> {
    Err("os dados saem no próximo início do deck".into())
}

/// Apaga a pasta da conta, e só ela. Recusa enquanto uma página da conta está viva.
pub async fn remove_data_store(app: &AppHandle, id: Uuid) -> Result<(), String> {
    if page_of(app, id).is_some() {
        return Err("a conta ainda tem uma página aberta".into());
    }
    let dir = store_dir(app, id);
    if !dir.exists() {
        return Ok(());
    }
    std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())
}

/// Uma página aberta na pasta de dados da conta, para ler os cookies dela.
fn page_of(app: &AppHandle, store: Uuid) -> Option<Webview> {
    let id = store.simple().to_string();
    let mut pages: Vec<Webview> = app
        .webviews()
        .into_values()
        .filter(|w| {
            let label = w.label();
            crate::accounts::id_from_label(label) == Some(store) || label.starts_with(&format!("live-{id}-"))
        })
        .collect();
    pages.sort_by_key(|w| !w.label().starts_with("acc-"));
    pages.into_iter().next()
}

type Cookies = Result<Vec<(String, String)>, String>;

/// Os cookies (nome, valor) da conta cujo domínio termina em `domain`, inclusive os HttpOnly. O
/// `CookieManager` só lista por endereço: pergunta pelo domínio e pelo `www.` dele.
pub async fn cookies(app: &AppHandle, store: Uuid, domain: &str) -> Result<Vec<(String, String)>, String> {
    let page = page_of(app, store).ok_or("nenhuma página da conta aberta")?;
    let domain = domain.trim_start_matches('.').to_owned();
    let (tx, rx) = oneshot::channel::<Cookies>();
    page.with_webview(move |platform| {
        let Some(manager) = platform.inner().website_data_manager().and_then(|m| m.cookie_manager()) else {
            let _ = tx.send(Err("o WebKitGTK não tem gerenciador de cookies".into()));
            return;
        };
        let addresses = [format!("https://{domain}/"), format!("https://www.{domain}/")];
        // Cada resposta entra em `found`; a última manda o resultado.
        let found = Rc::new(RefCell::new(Vec::<(String, String)>::new()));
        let pending = Rc::new(RefCell::new((addresses.len(), Some(tx))));
        for address in &addresses {
            let (found, pending, domain) = (found.clone(), pending.clone(), domain.clone());
            manager.cookies(address, None::<&Cancellable>, move |result| {
                let mut pending = pending.borrow_mut();
                pending.0 -= 1;
                match result {
                    Ok(list) => {
                        for mut cookie in list {
                            let host = cookie.domain().map(|d| d.to_string()).unwrap_or_default();
                            let host = host.trim_start_matches('.');
                            if host == domain || host.ends_with(&format!(".{domain}")) {
                                let pair = (cookie.name().map(|n| n.to_string()).unwrap_or_default(), cookie.value().map(|v| v.to_string()).unwrap_or_default());
                                if !found.borrow().contains(&pair) {
                                    found.borrow_mut().push(pair);
                                }
                            }
                        }
                    }
                    Err(err) => {
                        if let Some(tx) = pending.1.take() {
                            let _ = tx.send(Err(err.message().to_owned()));
                        }
                    }
                }
                if pending.0 == 0
                    && let Some(tx) = pending.1.take()
                {
                    let _ = tx.send(Ok(found.borrow().clone()));
                }
            });
        }
    })
    .map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(10), rx)
        .await
        .map_err(|_| "o WebKitGTK não respondeu".to_owned())?
        .map_err(|_| "o WebKitGTK não respondeu".to_owned())?
}

/// O WebKitGTK compila a mesma lista (`WebKitUserContentFilterStore`), mas as lives só rodam escondidas no
/// macOS e no Windows; aqui o bloqueio de anúncios não entra.
pub async fn compile_block_list(_app: &AppHandle) {
    eprintln!("[webkitgtk] bloqueio de anúncios das lives não disponível no Linux");
}

pub fn set_page_muted(webview: &Webview, muted: bool) {
    let _ = webview.with_webview(move |platform| platform.inner().set_is_muted(muted));
}

/// O WebKitGTK não diz o processo da página (só o `WebKitWebProcess`, sem ligação com a webview).
#[allow(dead_code)]
pub async fn web_process(_webview: &Webview) -> Option<u32> {
    None
}
