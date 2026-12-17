# Fase 1: spike de viabilidade (macOS 26.7, Tauri 2.11.6, wry 0.55.1)

## Como rodar

```
npm install
npm run tauri dev
DECK_KICK_SPIKE=1 DECK_KICK_CHANNEL=<canal> npm run tauri dev   # + os 3 players de teste da Kick
```

Autoteste das contas (usa uma pasta de dados separada; rode a fase 2 depois da 1, com a mesma pasta):

```
cd src-tauri
DECK_SELFTEST=1 DECK_DATA_DIR=/tmp/deck-teste cargo run
DECK_SELFTEST=2 DECK_DATA_DIR=/tmp/deck-teste cargo run
```

Fase 2 (layouts, ampliar, zoom, desligar, nome, reordenar, remover/restaurar): `DECK_SELFTEST=shell`.
Fase 3 (menos animações, eco, ULTRA, recompra): `DECK_SELFTEST=auto`.
Fase 4 (lives; precisa de internet e de um canal da Kick da lista no ar): `DECK_SELFTEST=lives`.
Extensão /hunt (baixa da loja do Firefox e injeta nas contas): `DECK_SELFTEST=hunt`. Com as contas de verdade, só
olhando a 1ª conta (botão, estado do socket, visibilidade): `DECK_SELFTEST=huntlive DECK_DATA_DIR="$HOME/Library/Application Support/com.darlanhermes.pokeidle-deck"`.

O resultado fica em `$DECK_DATA_DIR/selftest-<fase>.txt`. O log da Kick fica em `kick-spike.log`, na pasta de
dados (`~/Library/Application Support/com.darlanhermes.pokeidle-deck`).

## Resultados

| Item | Resultado | Como |
|---|---|---|
| 1. Contas isoladas por UUID | OK (autoteste: 27 checagens) | `with_webview_configuration` + `WKWebsiteDataStore(forIdentifier:)` |
| 1. Login sobrevive a reabrir | OK | cookie + localStorage voltam na fase 2 |
| 1. Remover não afeta as outras | OK | as outras seguem com a própria marca |
| 1. Layout 1/2/3/4 sem buraco | OK | `layout::grid` + testes unitários |
| 2. Script no documento + IPC | OK | `initialization_script` (recompra.js original + report.js) e capability `remote` só com `allow-account-report` |
| 3. JS com Promise | OK | `callAsyncJavaScript` via objc2 |
| 4. Kick 10+ min fora da tela | OK, 27/27 checagens em 13 min, nas 3 variantes | ver abaixo |
| 5. Menu nativo sobre as webviews | OK | `popup_menu_at` (NSMenu) |

## Kick: o que foi preciso

Sem tudo isto o player não toca oculto:

1. `mediaTypesRequiringUserActionForPlayback = none` (só dá passando uma `WKWebViewConfiguration` própria).
2. `visible.js`: a página se vê sempre `visible`. Sem isso o player nem anexa o stream (`readyState 0`) e pausa
   com `AbortError` assim que a janela fica coberta.
3. `WKPreferences` privadas `_pageVisibilityBasedProcessSuppressionEnabled = NO` e
   `_hiddenPageDOMTimerThrottlingEnabled = NO`. Sem isso o player para em poucos minutos e a página deixa de
   responder. `inactiveSchedulingPolicy = .none` sozinho não basta.
4. Mudo por `_setPageMuted:` (privada) e por JS.

Com isso, as 3 formas de esconder funcionaram: janela sem borda fora da tela, a mesma sem detecção de oclusão, e
webview filha oculta dentro da janela principal.

## Achados que mudam a Fase 2

- **O wry nunca libera a WKWebView que fecha** (`Drop` faz `retain()` de propósito). Consequências: o WebKit
  recusa apagar o data store ("Data store is in use") até o app fechar, e a página removida continuaria
  rodando. Contorno: `_close` (privada) na página ao remover, limpar o conteúdo do data store na hora e apagar a
  pasta no início seguinte (`pendingDelete` no deck.json).
- **A janela do Tauri tem conteúdo de tamanho cheio**: a barra de título fica por cima, e o WKWebView embaixo
  dela se desloca sozinho. O layout usa `contentLayoutRect` para começar abaixo da barra.
- APIs privadas usadas: `_close`, `_setPageMuted:`, `_setWindowOcclusionDetectionEnabled:`,
  `_pageVisibilityBasedProcessSuppressionEnabled`, `_hiddenPageDOMTimerThrottling*`. Tudo checado com
  `respondsToSelector:` antes. Impede App Store, não impede distribuição direta.

# Linux (WebKitGTK 4.1, `webkitgtk.rs`)

Porte feito com o `webview2.rs` de molde de interface e o `webkit.rs` de referência de comportamento. Tauri 2.11.6 /
wry 0.55.1 / webkit2gtk-rs 2.0.2, lib de sistema `libwebkit2gtk-4.1` 2.52.

**Validado:** `cargo check`, `cargo test` e `cargo build`. Um teste de fumaça com `cargo run` (pasta de dados temporária,
20 s) abriu o deck, criou a pasta `WebKitGTK/<uuid>` da 1ª conta e rodou sem pânico. **Não validado:** `call_async`,
cookies, mudo, lives e a barra de memória em execução; o CI só compila.

| Item | Como no Linux |
|---|---|
| Contas isoladas | `data_directory` por conta (`<dados>/WebKitGTK/<uuid>`); o wry cria um `WebsiteDataManager` por pasta |
| Sem `store` | `incognito(true)` (contexto efêmero) |
| JS com Promise | `webkit_web_view_call_async_javascript_function` (WebKitGTK ≥ 2.40), no mundo da página |
| Cookies (HttpOnly) | `CookieManager::cookies` por endereço (`https://<domínio>/` e `https://www.<domínio>/`), filtrados pelo domínio |
| Mudo | `webkit_web_view_set_is_muted` |
| Autoplay | o wry já libera (`AutoplayPolicy::Allow`) |
| Apagar conta | `wipe_data_store` recusa (os dados saem no início seguinte); `remove_data_store` apaga só a pasta do UUID e recusa com página da conta viva |
| Fechar página | o wry destrói o widget no `Drop`; `close_page` não faz nada |
| Processo da página | sem API: `web_process` devolve `None`; a barra de memória soma o `VmRSS` dos descendentes pelo `/proc` |
| Bloqueio de anúncios | não implementado (`compile_block_list` só registra) |
| Identificação do navegador | a do WebKitGTK, sem troca; sem tratamento da recusa de login da Twitch |

## Lacunas conhecidas

- **Lives escondidas:** a janela de lives fica oculta como no Windows, mas o WebKitGTK não tem as preferências
  privadas do macOS (`_hiddenPageDOMTimerThrottlingEnabled` etc.), então o player pode pausar. Tratado como não suportado.
- **Kick no deck e autotestes:** continuam só do macOS (`kick_stub.rs`, `selftest_stub.rs`).
- **`open_login`:** não existe. O Windows precisa dele por causa do WebView2; no Linux a aba de entrar da janela de lives
  faz o papel, como no macOS.
- **`DECK_DEBUG_PORT`:** só vale no Windows. No WebKitGTK o inspetor remoto é `WEBKIT_INSPECTOR_SERVER`, por processo.
- **X11 e Wayland:** nenhum dos dois foi testado.
