// Shadow masks in the MiSTer FPGA format (https://github.com/MiSTer-devel/ShadowMasks_MiSTer).
//
// File format (as read by MiSTer's Main_MiSTer/video.cpp):
//   # comments
//   v2                      <- optional; without it each cell is a 1-digit colour
//   W,H                     <- 1..16 each
//   CIO,CIO,...             <- H rows of W hex cells
//   Resolution=1080         <- optional extra variants; the last one whose
//   v2 / W,H / rows ...        resolution <= output height is used
//
// Each v2 cell is 0xCIO: C = colour bits (4 = red, 2 = green, 1 = blue),
// I = "on" intensity  (100% + I × 6.25%) applied to the channels in C,
// O = "off" intensity (O × 6.25%) applied to the other channels.
// v1 cells are just C, with fixed I = 2 and O = 0xA (MiSTer's default).
//
// Exposes window.Masks.
(function () {
  function parseSection(lines, res) {
    let w = -1, h = -1, v2 = false;
    const rows = [];
    for (const line of lines) {
      if (w === -1) {
        if (/^v2$/i.test(line)) { v2 = true; continue; }
        const m = /^(\d+)\s*,\s*(\d+)/.exec(line);
        if (!m) return null;
        w = Number(m[1]); h = Number(m[2]);
        if (w < 1 || h < 1 || w > 16 || h > 16) return null;
        continue;
      }
      const cells = line.split(',').map((s) => s.trim()).filter(Boolean).slice(0, w).map((s) => parseInt(s, 16));
      if (cells.length !== w || cells.some((c) => Number.isNaN(c))) return null;
      rows.push(cells.map((c) => (v2 ? c & 0x7ff : ((c & 7) << 8) | 0x2a)));
      if (rows.length === h) return { res, w, h, rows };
    }
    return null;
  }

  // Returns { name, author, sections: [{ res, w, h, rows }] } or throws.
  function parse(text, fallbackName = 'Custom mask') {
    const all = String(text).replace(/\r/g, '').split('\n');
    const meta = {};
    for (const l of all) {
      const m = /^#\s*([A-Za-z -]+):\s*(.+)$/.exec(l.trim());
      if (m) meta[m[1].trim().toLowerCase()] = m[2].trim();
    }
    const lines = all.map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

    // Split into blocks at "Resolution=" lines; the first block applies from 0.
    const blocks = [{ res: 0, lines: [] }];
    for (const l of lines) {
      const m = /^resolution\s*=\s*(\d+)/i.exec(l);
      if (m) blocks.push({ res: Number(m[1]), lines: [] });
      else blocks[blocks.length - 1].lines.push(l);
    }
    const sections = blocks.map((b) => parseSection(b.lines, b.res)).filter(Boolean);
    if (!sections.length) throw new Error('Not a MiSTer shadow mask file (no valid mask found).');
    return { name: meta.name || fallbackName, author: meta.author || '', sections };
  }

  // MiSTer: the last section (in file order) whose resolution <= output height.
  function pickSection(mask, outputHeight) {
    let chosen = mask.sections[0];
    for (const s of mask.sections) if (outputHeight >= s.res) chosen = s;
    return chosen;
  }

  // Per-channel multipliers for a cell, e.g. 0x44c -> [1.25, 0.75, 0.75].
  function cellFactors(cell) {
    const color = (cell >> 8) & 7, on = 1 + ((cell >> 4) & 15) / 16, off = (cell & 15) / 16;
    return [color & 4 ? on : off, color & 2 ? on : off, color & 1 ? on : off];
  }

  // RGBA texels (multiplier / 2, so 0..~1.94 fits in a byte) for a section,
  // optionally rotated 90° like MiSTer's "rotated" modes.
  function texels(section, rotate) {
    const w = rotate ? section.h : section.w;
    const h = rotate ? section.w : section.h;
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const cell = rotate ? section.rows[section.h - 1 - x][y] : section.rows[y][x];
        const f = cellFactors(cell);
        const i = (y * w + x) * 4;
        data[i] = Math.min(255, Math.round((f[0] / 2) * 255));
        data[i + 1] = Math.min(255, Math.round((f[1] / 2) * 255));
        data[i + 2] = Math.min(255, Math.round((f[2] / 2) * 255));
        data[i + 3] = 255;
      }
    }
    return { w, h, data };
  }

  // ---- Bundled presets ---------------------------------------------------------------
  const presets = (window.MASK_PRESETS || []).map((p) => ({ ...p, id: 'preset:' + p.id }));

  // Options for the settings select: [value, label, group].
  function options() {
    const opts = [['off', 'None'], ['builtin', 'Simple RGB (built-in)']];
    for (const p of presets) opts.push([p.id, p.name, p.group]);
    return opts;
  }

  const cache = new Map();
  function get(id) {
    const entry = presets.find((p) => p.id === id);
    if (!entry) return null;
    if (!cache.has(id)) {
      try { cache.set(id, parse(entry.text, entry.name)); } catch (_) { cache.set(id, null); }
    }
    return cache.get(id);
  }

  window.Masks = { parse, pickSection, texels, cellFactors, options, get };
})();
