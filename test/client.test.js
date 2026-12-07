import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../client.js", import.meta.url), "utf8");

function reactStub() {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, () => {}],
  };
}

/** Evaluate client.js in a bare sandbox and capture the module it registers. */
function loadClient() {
  let loaded;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(module) {
          loaded = module;
        },
      },
    },
  };
  vm.runInNewContext(SOURCE, sandbox, { filename: "client.js" });
  assert.ok(loaded, "client.js must call __ModuleLoader__.load");
  return loaded;
}

function fakeContext() {
  const registered = [];
  const dictionaries = [];
  const injected = [];
  return {
    registered,
    dictionaries,
    injected,
    ctx: {
      locale: {
        register(ns, dicts) {
          dictionaries.push({ ns, dicts });
          return () => {};
        },
        bind(ns) {
          return (key) => `${ns}.${key}`;
        },
      },
      slots: {
        inject(name, callback) {
          injected.push(name);
          callback();
          return () => {};
        },
        register(spec, view) {
          registered.push({ spec, view });
          return () => {};
        },
      },
      effect(fn) {
        return fn();
      },
    },
  };
}

test("client.js registers a web module with its own stylesheet", () => {
  const module = loadClient();
  assert.equal(module.id, "dsh-aft");

  const css = module.meta().stylesheets["client.css"].text();
  assert.match(css, /\.aft-root/);
  assert.match(css, /--dsw-alias-border-l1/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, "styles must not hard-code colours");
  assert.doesNotMatch(SOURCE, /\bdocument\b/, "client code must not read the DOM");
  assert.doesNotMatch(SOURCE, /dsh-client-ui-primitives/);
});

test("apply registers settings, sidebar and main slots", () => {
  const module = loadClient();
  const { ctx, registered, injected } = fakeContext();
  const exports = module.factory(() => reactStub());

  assert.deepEqual([...exports.inject], ["slots"]);
  exports.apply(ctx);

  assert.deepEqual([...injected].sort(), ["main", "settings.section", "sidebar.panellist"]);
  assert.equal(registered.length, 3);

  for (const entry of registered) {
    assert.equal(entry.spec.id, "aft");
    assert.equal(entry.spec.order, 6);
    assert.equal(typeof entry.spec.label, "string");
    assert.ok(entry.spec.label.length > 0);
  }

  const byName = new Map(registered.map((entry) => [entry.spec.name, entry]));
  assert.equal(byName.get("settings.section").view, byName.get("main").view);
  assert.equal(typeof byName.get("sidebar.panellist").view, "function");
  assert.equal(typeof byName.get("settings.section").spec.inject().rpc, "function");
});

test("the inline dictionaries match locale/*.json key for key", () => {
  const module = loadClient();
  const { ctx, dictionaries } = fakeContext();
  module.factory(() => reactStub()).apply(ctx);

  const entry = dictionaries[0];
  assert.equal(entry.ns, "aft");
  const zhKeys = Object.keys(entry.dicts.zh).sort();
  const enKeys = Object.keys(entry.dicts.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  assert.ok(zhKeys.includes("panel.title"));
  assert.ok(zhKeys.includes("action.selftest"));

  for (const lang of ["en", "zh"]) {
    const file = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), "utf8"));
    assert.ok(file.meta.title, `${lang}.json needs meta.title`);
    assert.ok(file.meta.description, `${lang}.json needs meta.description`);
    for (const key of Object.keys(file.messages)) {
      assert.ok(entry.dicts[lang][key], `${lang}.json key ${key} is missing from the client dictionary`);
    }
  }
});

test("Panel renders the loading state and the sidebar entry renders an icon", () => {
  const module = loadClient();
  const { ctx, registered } = fakeContext();
  module.factory(() => reactStub()).apply(ctx);

  const byName = new Map(registered.map((entry) => [entry.spec.name, entry]));
  const tree = byName.get("settings.section").view({ t: (key) => key, rpc: async () => ({}) });
  assert.equal(tree.type, "div");
  assert.equal(tree.props.className, "aft-root");

  const icon = byName.get("sidebar.panellist").view();
  assert.equal(icon.type, "svg");
});
