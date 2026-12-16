// Shader / output settings: schema, persistence (localStorage) and the settings panel.
// Exposes window.Settings = { values, onChange(cb), set(key, value), reset() }.
(function () {
  const STORAGE_KEY = "crt-browser-settings-v1";

  const RESOLUTIONS = [
    "320x240",
    "400x300",
    "512x384",
    "640x480",
    "800x600",
    "1024x768",
    "1280x960",
    "1600x1200",
  ];
  const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5];

  // type: 'select' | 'check' | 'range'. fmt: how the value is shown next to the label.
  const pct = (v) => Math.round(v * 100) + "%";
  const SCHEMA = [
    { section: "Output" },
    { key: "enabled", label: "CRT effect", type: "check", def: true },
    {
      key: "resolution",
      label: "Resolution",
      type: "select",
      def: "1024x768",
      options: RESOLUTIONS.map((r) => [r, r.replace("x", " × ")]),
    },
    {
      key: "zoom",
      label: "Page zoom",
      type: "select",
      def: 1,
      options: ZOOMS.map((z) => [z, pct(z)]),
    },
    { key: "sharp", label: "Sharp pixels", type: "check", def: false },
    { key: "integerScale", label: "Integer scale", type: "check", def: false },

    { section: "Geometry" },
    {
      key: "curvature",
      label: "Curvature",
      type: "range",
      min: 0,
      max: 0.4,
      step: 0.01,
      def: 0.18,
      fmt: pct,
    },
    {
      key: "overscan",
      label: "Overscan",
      type: "range",
      min: 0,
      max: 0.35,
      step: 0.005,
      def: 0.03,
      fmt: pct,
    },
    {
      key: "corner",
      label: "Corner rounding",
      type: "range",
      min: 0,
      max: 0.3,
      step: 0.01,
      def: 0.06,
      fmt: pct,
    },

    { section: "Picture" },
    {
      key: "brightness",
      label: "Brightness",
      type: "range",
      min: 0.5,
      max: 2,
      step: 0.01,
      def: 1.15,
      fmt: pct,
    },
    {
      key: "scanlines",
      label: "Scanlines",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.5,
      fmt: pct,
    },
    {
      key: "mask",
      label: "Phosphor mask",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.4,
      fmt: pct,
    },
    {
      key: "glow",
      label: "Glow",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.35,
      fmt: pct,
    },
    {
      key: "aberration",
      label: "Color fringing",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.35,
      fmt: pct,
    },
    {
      key: "vignette",
      label: "Vignette",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.5,
      fmt: pct,
    },

    { section: "Signal" },
    {
      key: "noise",
      label: "Noise",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.25,
      fmt: pct,
    },
    {
      key: "flicker",
      label: "Flicker",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.3,
      fmt: pct,
    },
    {
      key: "jitter",
      label: "Sync jitter",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.3,
      fmt: pct,
    },
    {
      key: "rollbar",
      label: "Rolling bar",
      type: "range",
      min: 0,
      max: 1,
      step: 0.01,
      def: 0.3,
      fmt: pct,
    },
  ];
  const FIELDS = SCHEMA.filter((f) => f.key);

  const defaults = () => Object.fromEntries(FIELDS.map((f) => [f.key, f.def]));

  function load() {
    const values = defaults();
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      for (const f of FIELDS) if (f.key in saved) values[f.key] = saved[f.key];
    } catch (_) {
      /* storage unavailable or corrupt: use defaults */
    }
    if (!RESOLUTIONS.includes(values.resolution))
      values.resolution = defaults().resolution;
    return values;
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(values));
    } catch (_) {}
  }

  const values = load();
  const listeners = [];
  const controls = {}; // key -> { input, val }

  function emit(key) {
    for (const cb of listeners) cb(key, values);
  }

  function set(key, value) {
    values[key] = value;
    syncControl(key);
    save();
    emit(key);
  }

  function reset() {
    Object.assign(values, defaults());
    for (const f of FIELDS) syncControl(f.key);
    save();
    emit(null);
  }

  function syncControl(key) {
    const c = controls[key];
    if (!c) return;
    const f = FIELDS.find((x) => x.key === key);
    if (f.type === "check") c.input.checked = !!values[key];
    else c.input.value = String(values[key]);
    if (c.val) c.val.textContent = f.fmt(values[key]);
  }

  function buildPanel(container) {
    for (const f of SCHEMA) {
      if (f.section) {
        const h = document.createElement("h3");
        h.textContent = f.section;
        container.appendChild(h);
        continue;
      }
      const row = document.createElement("div");
      row.className = "row";
      const id = "set-" + f.key;
      const label = document.createElement("label");
      label.htmlFor = id;
      label.textContent = f.label;
      row.appendChild(label);

      let input,
        val = null;
      if (f.type === "select") {
        input = document.createElement("select");
        for (const [v, text] of f.options) {
          const o = document.createElement("option");
          o.value = String(v);
          o.textContent = text;
          input.appendChild(o);
        }
        input.onchange = () =>
          set(
            f.key,
            typeof f.def === "number" ? Number(input.value) : input.value,
          );
        row.appendChild(input);
      } else if (f.type === "check") {
        input = document.createElement("input");
        input.type = "checkbox";
        input.onchange = () => set(f.key, input.checked);
        row.appendChild(input);
      } else {
        val = document.createElement("span");
        val.className = "val";
        row.appendChild(val);
        input = document.createElement("input");
        input.type = "range";
        input.min = f.min;
        input.max = f.max;
        input.step = f.step;
        input.oninput = () => set(f.key, Number(input.value));
        input.ondblclick = () => set(f.key, f.def); // double-click a slider to reset it
        row.appendChild(input);
      }
      input.id = id;
      controls[f.key] = { input, val };
      syncControl(f.key);
      container.appendChild(row);
    }
  }

  // Keep every open window in sync when settings change in one of them.
  window.addEventListener("storage", (e) => {
    if (e.key !== STORAGE_KEY) return;
    const next = load();
    Object.assign(values, next);
    for (const f of FIELDS) syncControl(f.key);
    emit(null);
  });

  window.Settings = {
    values,
    set,
    reset,
    onChange: (cb) => listeners.push(cb),
    buildPanel,
    resolution: () => values.resolution.split("x").map(Number),
  };
})();
