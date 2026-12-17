import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type Cockpit = { html: string; scripts: Record<string, string>; manifest: { version: string; short_name?: string } };
type Callback = (value?: unknown) => void;
type Listener = (...args: unknown[]) => void;

// O cockpit da Rotom Sniper é a página da extensão; aqui ela roda com o `chrome` que espera, ligado à
// conta desta janela.
async function start() {
  const cockpit = await invoke<Cockpit>("rotom_cockpit");

  const eventOf = (list: Listener[]) => ({
    addListener: (f: Listener) => list.push(f),
    removeListener: (f: Listener) => {
      const i = list.indexOf(f);
      if (i >= 0) list.splice(i, 1);
    },
    hasListener: (f: Listener) => list.includes(f),
  });
  const keysOf = (keys: unknown) =>
    keys == null ? null : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys as object);
  const withCallback = <T>(promise: Promise<T>, callback?: Callback) => {
    if (typeof callback === "function") promise.then((v) => callback(v), () => callback(undefined));
    return promise;
  };

  const changed: Listener[] = [];
  await listen<Record<string, unknown>>("rotom-changed", (event) => changed.slice().forEach((f) => f(event.payload, "local")));

  const TAB_ID = 1;
  const extension = {
    runtime: {
      id: cockpit.manifest.short_name ?? "rotom-sniper",
      lastError: undefined,
      getManifest: () => cockpit.manifest,
      getURL: (file: string) => file,
      onMessage: eventOf([]),
      sendMessage: () => {},
    },
    storage: {
      local: {
        get(keys?: unknown, callback?: Callback) {
          const defaults = keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {};
          return withCallback(
            invoke<Record<string, unknown>>("rotom_storage_get", { keys: keysOf(keys) }).then((found) => ({ ...defaults, ...found })),
            callback,
          );
        },
        set(items: Record<string, unknown>, callback?: Callback) {
          return withCallback(invoke("rotom_storage_set", { items: items ?? {} }).then(() => undefined), callback);
        },
        remove(keys: unknown, callback?: Callback) {
          return withCallback(invoke("rotom_storage_remove", { keys: keysOf(keys) ?? [] }).then(() => undefined), callback);
        },
      },
      onChanged: eventOf(changed),
    },
    tabs: {
      query(_info: unknown, callback?: Callback) {
        const tabs = invoke<boolean>("rotom_game_open").then((open) =>
          open ? [{ id: TAB_ID, url: "https://pokeidle.io/", active: true, windowId: 1 }] : [],
        );
        return withCallback(tabs, callback);
      },
      sendMessage(_tabId: number, message: unknown, callback?: Callback) {
        return withCallback(
          invoke("rotom_send", { message }).then(() => ({ ok: true })),
          callback,
        );
      },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
  };

  // No Windows o `window.chrome` é do WebView2 (o `chrome.webview` leva os comandos ao deck): só se acrescenta.
  const host = window as unknown as { chrome?: Record<string, unknown> };
  host.chrome = Object.assign(host.chrome ?? {}, extension);

  const inline = (file: string) => (cockpit.scripts[file] ?? "").replace(/<\/script/gi, "<\\/script");
  // Os selects: sem a aparência nativa o tema escuro do sistema (GTK) não pinta a caixa e a lista de branco
  // por cima das cores do cockpit. A seta é desenhada aqui; as cores são as do próprio cockpit.
  const fix = `<style>
    :root { color-scheme: dark; }
    select { -webkit-appearance: none !important; appearance: none !important; padding-right: 24px !important;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23c4c9d2' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") !important;
      background-repeat: no-repeat !important; background-position: right 8px center !important; }
    select option { background: var(--vao, #1f2229); color: var(--sobre-mad, #e6e8ec); }
  </style>`;
  const html = cockpit.html.replace("</head>", () => `${fix}</head>`).replace(/<script src="([^"]+)"><\/script>/g, (tag, file: string) =>
    file in cockpit.scripts ? `<script>${inline(file)}</script>` : tag,
  );
  document.open();
  document.write(html);
  document.close();
}

start().catch((err) => {
  document.body.textContent = `Não abriu o cockpit: ${err}`;
});
