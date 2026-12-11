/* global L, GeoTIFF, proj4, radarURL, floorToFiveMinutes, testImage */
"use strict";

const bucket = "https://s3.r1.cloud.eumetsat.int/openradar-24h/";
const projection = "+proj=laea +lat_0=55 +lon_0=10 +x_0=1950000 +y_0=-2100000 +ellps=WGS84 +units=m +no_defs";
const frameName = /OPERA@(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})@0@(DBZH|RATE)\.tiff?$/i;
const products = {
  DBZH: { width: 3800, height: 4400, spacing: 1000, unit: "dBZ", breaks: [25, 40] },
  RATE: { width: 1900, height: 2200, spacing: 2000, unit: "mm/h", breaks: [1, 5] },
};
const frameStatus = document.querySelector("#status");
const registration = document.querySelector("#registration");
const inspection = document.querySelector("#inspection");
const latest = document.querySelector("#latest");
const fileInput = document.querySelector("#file");
const target = document.querySelector("#target");
const weak = document.querySelector("#weak");
const coverage = document.querySelector("#coverage");
const ipmaFilter = document.querySelector("#ipma-filter");
const opacity = document.querySelector("#opacity");

if (!window.L || !window.GeoTIFF || !window.proj4) {
  frameStatus.textContent = "Could not load Leaflet, GeoTIFF.js or proj4. Check network access and reload.";
} else {
  startLab();
}

function startLab() {
  const view = L.latLngBounds([36.8, -13.1], [42.3, -6.5]);
  const map = L.map("map").fitBounds(view);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    noWrap: true,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  const mercator = L.CRS.EPSG3857;
  const southwest = mercator.project(view.getSouthWest());
  const northeast = mercator.project(view.getNorthEast());
  const toRadar = proj4("EPSG:3857", projection);
  const fromGeographic = proj4("EPSG:4326", projection);
  const canvas = document.createElement("canvas");
  canvas.width = 820;
  canvas.height = Math.round(canvas.width * (northeast.y - southwest.y) / (northeast.x - southwest.x));
  const context = canvas.getContext("2d");
  const frames = {};
  let product = "DBZH";
  let overlay;
  let cellOutline;
  let selected;

  map.on("click", ({ latlng }) => inspect(latlng));
  // Geographic reference points for comparing the pixel footprint with the basemap.
  for (const [name, lat, lon] of [
    ["Cabo da Roca", 38.7804, -9.4989],
    ["Cabo de São Vicente", 37.0221, -8.9966],
    ["Nazaré headland", 39.6073, -9.0865],
  ]) {
    L.circleMarker([lat, lon], {
      radius: 5, color: "#142733", fillColor: "#fff", fillOpacity: 1, bubblingMouseEvents: false,
    })
      .bindTooltip(name)
      .on("click", ({ latlng }) => inspect(latlng, name))
      .addTo(map);
  }


  latest.addEventListener("click", () => runLoad(async () => {
    const now = Date.now();
    const requested = target.value ? Date.parse(target.value + "Z") : null;
    if (requested !== null && (!Number.isFinite(requested) || requested > now || now - requested > 86400000)) {
      throw new Error("Choose a UTC target within the last 24 hours.");
    }
    let inventoryError;
    const entries = await listFrames(now).catch(error => {
      inventoryError = error;
      return [];
    });
    const anchor = requested ?? entries.find(entry => entry.product === "RATE")?.time ?? entries[0]?.time ?? now;
    const jobs = Object.keys(products).map(code => loadProduct(code, anchor, async () => {
      if (inventoryError) throw inventoryError;
      const entry = entries.filter(entry => entry.product === code && Math.abs(entry.time - anchor) <= 15 * 60000)
        .sort((a, b) => distanceOrder(a.time, b.time, anchor))[0];
      if (!entry) throw new Error("No frame within 15 min of target.");
      const url = bucket + entry.key.split("/").map(encodeURIComponent).join("/");
      const signal = AbortSignal.timeout(25000);
      const tiff = await GeoTIFF.fromUrl(url, { allowFullFile: false, blockSize: 16384, cacheSize: 32 }, signal);
      return decode(tiff, entry, signal);
    }));
    jobs.push(loadProduct("IPMA", anchor, () => findIpmaFrame(anchor, now)));
    await Promise.all(jobs);
    frameStatus.textContent = "Comparison target " + utcLabel(anchor) + ". Select a product to switch layers at the same map position.";
  }));
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    if (file) runLoad(async () => {
      const tiff = await GeoTIFF.fromBlob(file);
      const image = await tiff.getImage();
      const entry = parseFrame(file.name) ?? {
        product: image.getGDALMetadata(0)?.DESCRIPTION,
        time: null,
      };
      if (!Object.hasOwn(products, entry.product)) throw new Error("Expected an OPERA CIRRUS or NIMBUS GeoTIFF.");
      await loadProduct(entry.product, entry.time, () => decodeImage(image, entry));
      document.querySelector('input[name="product"][value="' + entry.product + '"]').checked = true;
      product = entry.product;
      showProduct();
      frameStatus.textContent = entry.time === null
        ? "Local GeoTIFF · observation time unavailable."
        : "Local target " + utcLabel(entry.time) + ". Other layers retain their original times.";
    });
    fileInput.value = "";
  });
  for (const radio of document.querySelectorAll('input[name="product"]')) {
    radio.addEventListener("change", () => {
      product = radio.value;
      showProduct();
    });
  }
  for (const code of Object.keys(products)) {
    document.querySelector("#threshold-" + code).addEventListener("change", refreshRaster);
  }
  weak.addEventListener("change", refreshRaster);
  coverage.addEventListener("change", refreshRaster);
  ipmaFilter.addEventListener("change", applyIpmaFilter);
  opacity.addEventListener("input", () => overlay?.setOpacity(Number(opacity.value)));

  async function runLoad(task) {
    latest.disabled = fileInput.disabled = true;
    frameStatus.textContent = "Loading radar frames…";
    try {
      await task();
    } catch (error) {
      frameStatus.textContent = error.message;
    } finally {
      latest.disabled = fileInput.disabled = false;
    }
  }

  async function loadProduct(code, anchor, open) {
    const label = document.querySelector("#frame-" + code);
    const previous = frames[code];
    label.textContent = previous ? "Loading · still showing " + frameLabel(previous.time, anchor) : "Loading…";
    try {
      const frame = await open();
      if (code === product) showProduct(frame);
      frames[code] = frame;
      label.textContent = frameLabel(frame.time, anchor);
    } catch (error) {
      if (previous && code === product) showProduct(previous);
      label.textContent = error.message + (previous ? " Still showing " + frameLabel(previous.time, anchor) + "." : "");
    }
  }

  async function decode(tiff, entry, signal) {
    return decodeImage(await tiff.getImage(), entry, signal);
  }

  async function decodeImage(image, entry, signal) {
    const grid = readGrid(image, entry.product);
    const { indices, window } = projectRaster(grid);
    const [values] = await image.readRasters({ window, samples: [0], signal });
    return { ...entry, grid, indices, window, values };
  }

  function showProduct(frame = frames[product]) {
    overlay?.remove();
    overlay = undefined;
    for (const code of [...Object.keys(products), "IPMA"]) {
      document.querySelector("#controls-" + code).hidden = code !== product;
    }
    document.querySelector("#weak-control").hidden = product === "IPMA";
    document.querySelector("#coverage-control").hidden = product === "IPMA";
    document.querySelector("#legend").hidden = product === "IPMA";
    registration.textContent = frame?.grid ? cornerCheck(frame.grid, fromGeographic) : "";
    if (frame?.grid) render(frame);
    if (frame?.url) {
      overlay = L.imageOverlay(frame.url, [[34.011513, -12.454795], [43.792862, -4.345465]], {
        opacity: Number(opacity.value), alt: "IPMA radar",
      }).addTo(map);
      applyIpmaFilter();
    }
    if (selected) inspect(selected.latlng, selected.name, frame);
  }

  function applyIpmaFilter() {
    if (product === "IPMA" && overlay?.getElement()) {
      overlay.getElement().style.filter = ipmaFilter.checked ? "url(#radar-threshold-05)" : "";
    }
  }

  function refreshRaster() {
    const frame = frames[product];
    if (frame?.grid) {
      render(frame);
      if (selected) inspect(selected.latlng, selected.name);
    }
  }

  function cutoff() {
    return Number(document.querySelector("#threshold-" + product).value);
  }

  function projectRaster(grid) {
    const indices = new Int32Array(canvas.width * canvas.height).fill(-1);
    const stepX = (northeast.x - southwest.x) / canvas.width;
    const stepY = (northeast.y - southwest.y) / canvas.height;
    let left = grid.width;
    let top = grid.height;
    let right = 0;
    let bottom = 0;
    for (let row = 0; row < canvas.height; row++) {
      const y = northeast.y - (row + 0.5) * stepY;
      for (let col = 0; col < canvas.width; col++) {
        const x = southwest.x + (col + 0.5) * stepX;
        const [radarX, radarY] = toRadar.forward([x, y]);
        const [sourceCol, sourceRow] = sourceCell(grid, radarX, radarY);
        if (!insideGrid(grid, sourceCol, sourceRow)) continue;
        indices[row * canvas.width + col] = sourceRow * grid.width + sourceCol;
        left = Math.min(left, sourceCol);
        top = Math.min(top, sourceRow);
        right = Math.max(right, sourceCol + 1);
        bottom = Math.max(bottom, sourceRow + 1);
      }
    }
    // Include edge cells that a map click can reach between output pixel centres.
    return {
      indices,
      window: [Math.max(0, left - 2), Math.max(0, top - 2),
        Math.min(grid.width, right + 2), Math.min(grid.height, bottom + 2)],
    };
  }

  function render(frame) {
    const pixels = context.createImageData(canvas.width, canvas.height);
    const minimum = cutoff();
    for (let pixel = 0; pixel < frame.indices.length; pixel++) {
      const index = frame.indices[pixel];
      const value = index < 0 ? undefined : windowValue(frame, index % frame.grid.width, Math.floor(index / frame.grid.width));
      pixels.data.set(pixelColour(value, minimum, products[product].breaks, weak.checked, coverage.checked), pixel * 4);
    }
    context.putImageData(pixels, 0, 0);
    const url = canvas.toDataURL();
    if (overlay) {
      overlay.setUrl(url);
    } else {
      overlay = L.imageOverlay(url, view, { opacity: Number(opacity.value), alt: "OPERA " + product }).addTo(map);
    }
  }

  function inspect(latlng, name, frame = frames[product]) {
    selected = { latlng, name };
    if (cellOutline) {
      cellOutline.remove();
      cellOutline = undefined;
    }
    const label = `${name ? name + " · " : ""}${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`;
    if (frame?.url) {
      inspection.textContent = label + " · IPMA rendered image";
      return;
    }
    if (!frame || !view.contains(latlng)) {
      inspection.textContent = `${label} · ${frame ? "Outside the lab view" : "Load a frame to inspect this point"}`;
      return;
    }
    const { grid } = frame;
    const [col, row] = sourceCell(grid, ...fromGeographic.forward([latlng.lng, latlng.lat]));
    if (!insideGrid(grid, col, row)) {
      inspection.textContent = `${label} · Outside source grid`;
      return;
    }
    const value = windowValue(frame, col, row);
    const state = pixelState(value, cutoff());
    const reading = Number.isFinite(value) && value !== -9999000 ? ` · ${value.toFixed(2)} ${products[product].unit}` : "";
    inspection.textContent = `${label} · Column ${col}, row ${row} · ${state}${reading}`;
    const corners = [[col, row], [col + 1, row], [col + 1, row + 1], [col, row + 1]];
    cellOutline = L.polygon(corners.map(([x, y]) => {
      const [lon, lat] = fromGeographic.inverse([grid.x + x * grid.dx, grid.y + y * grid.dy]);
      return [lat, lon];
    }), { color: "#152531", weight: 2, fill: false, interactive: false }).addTo(map);
  }
}


async function listFrames(now) {
  // Search both UTC dates in the retention window. Near midnight a match may be on either side.
  const entries = [];
  for (const dayOffset of [0, 1]) {
    const date = new Date(now - dayOffset * 86400000);
    const prefix = date.toISOString().slice(0, 10).replaceAll("-", "/") + "/OPERA/COMP/";
    let token;
    do {
      const query = new URLSearchParams({ "list-type": "2", prefix, "max-keys": "1000" });
      if (token) query.set("continuation-token", token);
      const response = await fetch(bucket + "?" + query, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error("OPERA inventory returned HTTP " + response.status + ".");
      const xml = new DOMParser().parseFromString(await response.text(), "application/xml");
      if (xml.documentElement.localName !== "ListBucketResult") throw new Error("Invalid OPERA inventory.");
      for (const key of xml.getElementsByTagNameNS("*", "Key")) {
        const entry = parseFrame(key.textContent);
        if (entry && entry.time <= now) entries.push(entry);
      }
      token = xml.getElementsByTagNameNS("*", "NextContinuationToken")[0]?.textContent;
    } while (token);
  }
  return entries.sort((a, b) => b.time - a.time);
}

function parseFrame(key) {
  const match = key.match(frameName);
  if (!match) return null;
  const [, year, month, day, hour, minute, product] = match;
  const time = Date.parse(year + "-" + month + "-" + day + "T" + hour + ":" + minute + "Z");
  return Number.isFinite(time) ? { key, time, product: product.toUpperCase() } : null;
}

function utcLabel(time) {
  return new Date(time).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function frameLabel(time, anchor) {
  if (time === null) return "Observation time unavailable";
  const age = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (anchor === null) return utcLabel(time) + " · " + age + " min old at load";
  const offset = Math.round((time - anchor) / 60000);
  const match = offset === 0 ? "at target" : Math.abs(offset) + " min " + (offset < 0 ? "before" : "after") + " target";
  return utcLabel(time) + " · " + age + " min old at load · " + match;
}

function distanceOrder(a, b, anchor) {
  return Math.abs(a - anchor) - Math.abs(b - anchor) || a - b;
}

async function findIpmaFrame(anchor, now) {
  const base = floorToFiveMinutes(new Date(anchor)).getTime();
  const candidates = [-3, -2, -1, 0, 1, 2, 3].map(offset => base + offset * 5 * 60000)
    .filter(time => time <= now && Math.abs(time - anchor) <= 15 * 60000)
    .sort((a, b) => distanceOrder(a, b, anchor));
  for (const time of candidates) {
    const url = radarURL(new Date(time));
    if (await testImage(url)) return { url, time };
  }
  throw new Error("No IPMA image within 15 min of target.");
}

function readGrid(image, product) {
  const expected = products[product];
  const keys = image.getGeoKeys();
  const directory = image.getFileDirectory();
  const [x, y] = image.getOrigin();
  const [dx, dy] = image.getResolution();
  const width = image.getWidth();
  const height = image.getHeight();
  if (keys?.ProjCoordTransGeoKey !== 10 || keys.GTRasterTypeGeoKey !== 1 ||
      keys.ProjLinearUnitsGeoKey !== 9001 || keys.GeogEllipsoidGeoKey !== 7030 ||
      keys.ProjCenterLatGeoKey !== 55 || keys.ProjCenterLongGeoKey !== 10 ||
      keys.ProjFalseEastingGeoKey !== 1950000 || keys.ProjFalseNorthingGeoKey !== -2100000 ||
      directory.ModelTransformation || width !== expected.width || height !== expected.height ||
      !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1 || Math.abs(y) > 1 ||
      !Number.isFinite(dx) || !Number.isFinite(dy) ||
      Math.abs(dx - expected.spacing) > 0.01 || Math.abs(dy + expected.spacing) > 0.01 ||
      directory.SampleFormat?.[0] !== 3 || directory.BitsPerSample?.[0] !== 32 ||
      image.getGDALNoData() !== -9999000) {
    throw new Error("Unexpected OPERA grid or no-data value for " + product + ".");
  }
  return { x, y, dx, dy, width, height };
}

function sourceCell({ x, y, dx, dy }, radarX, radarY) {
  return [Math.floor((radarX - x) / dx), Math.floor((radarY - y) / dy)];
}

function insideGrid(grid, col, row) {
  return col >= 0 && row >= 0 && col < grid.width && row < grid.height;
}

function windowValue(frame, col, row) {
  const [left, top, right, bottom] = frame.window;
  if (col < left || row < top || col >= right || row >= bottom) return undefined;
  return frame.values[(row - top) * (right - left) + col - left];
}

function pixelState(value, cutoff) {
  if (value === undefined) return "Outside loaded grid";
  if (Number.isNaN(value)) return "Undetect";
  if (value === -9999000 || !Number.isFinite(value)) return "No data";
  return value < cutoff ? "Echo below display threshold" : "Visible echo";
}

function pixelColour(value, cutoff, breaks, showWeak, showCoverage) {
  switch (pixelState(value, cutoff)) {
    case "Outside loaded grid": return showCoverage ? [183, 195, 202, 180] : [0, 0, 0, 0];
    case "Undetect": return [0, 0, 0, 0];
    case "No data": return showCoverage ? [92, 71, 110, 200] : [0, 0, 0, 0];
    case "Echo below display threshold": return showWeak ? [230, 196, 94, 195] : [0, 0, 0, 0];
    default:
      if (value >= breaks[1]) return [224, 110, 47, 255];
      if (value >= breaks[0]) return [49, 103, 169, 255];
      return [26, 147, 173, 255];
  }
}

function cornerCheck(grid, transform) {
  // ODIM HDF5 corners transcribed in the handoff, separate from the TIFF georeferencing.
  const corners = [
    [-10.4345768, 31.7462153, 0, grid.height],
    [29.4210386, 31.9876503, grid.width, grid.height],
    [-39.5357864, 67.0228328, 0, 0],
    [57.8119648, 67.6210371, grid.width, 0],
  ];
  const maxError = Math.max(...corners.map(([lon, lat, col, row]) => {
    const [x, y] = transform.forward([lon, lat]);
    return Math.hypot(x - (grid.x + col * grid.dx), y - (grid.y + row * grid.dy));
  }));
  const outcome = maxError < grid.dx ? "within one source pixel" : "exceeds one source pixel";
  return `HDF5 corner check: maximum offset ${maxError.toFixed(1)} m (${outcome}). Select a coastal marker and zoom in to compare its source cell with the basemap.`;
}
