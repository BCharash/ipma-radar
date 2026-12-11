# Praias de Portugal — public radar and precipitation nowcasting

Technical handoff • 10 December 2026 • Investigation through diagnostic v1.5

The companion v1.5 source, v1.3 JSON and Paris `opera-sequence.radar` are external handoff artifacts and are absent from this checkout. The measurements and replay format below remain available here.

## Objective and constraints
Build location-specific short-term precipitation predictions for beaches, ideally at five-minute intervals over the next 30–60 minutes, with a possible longer horizon only if validated. Praias de Portugal is an HTML/JavaScript PWA hosted on GitHub Pages, already using Open-Meteo and IPMA radar displays. Use free, publicly available data, no paid API, no mandatory backend or secret keys. Keep processing practical on an iPhone 12 Pro Max as well as desktop browsers. Do not modify the existing application until its current source is supplied and the standalone prototype is validated. Open-Meteo remains useful for longer-horizon forecasts; interpolated 15-minute model output is not equivalent to radar nowcasting.

## Executive conclusion
Direct browser access to numerical EUMETNET OPERA radar data has been demonstrated on iPhone Edge (iOS 27.2.1, local file://). GeoTIFF and HDF5 decoding both work. The original apparent failure (all null values in Portugal) was caused by intentional NaN encoding for undetectable precipitation and JSON serialization of NaN as null. Positive precipitation controls in Paris and an offshore missing-data control establish that the decoder distinguishes these states. This is a feasibility milestone, not proof of operational forecast accuracy or complete Portuguese coverage. Subsequent v1.4 and v1.5 tests demonstrated regional sequences and experimental five-minute motion-based verification; see the current-status sections below. No operational forecast engine exists yet.

## Data sources and discovery
- Primary object store: `https://s3.r1.cloud.eumetsat.int/openradar-24h/`
- Backup tested: `https://object-store.os-api.cci1.ecmwf.int/openradar-24h-backup/` — repeatedly failed with browser `TypeError: Load failed`; cause not established (could be CORS/network/service). Do not rely on it yet.
- MeteoGate discovery endpoint: `https://api.meteogate.eu/eu-eumetnet-weather-radar/collections/observations/locations/0-20010-0-OPERA` with `datetime=<UTC start>/<UTC end>&f=CoverageJSON&standard_name=DBZH` or `RATE`. Both returned HTTP 200 repeatedly.
- S3 listing: `?list-type=2&prefix=2026%2F12%2F10%2FOPERA%2FCOMP%2F&max-keys=1000`. Generate UTC date prefix dynamically; handle midnight, pagination, missing frames, delayed publication and duplicates. Parse timestamp from filename, not listing order. Example key `2026/12/10/OPERA/COMP/OPERA@20261210T1010@0@DBZH.tiff`; equivalent `.h5` exists. URL-encode path segments.
- Latest v1.3 inventory: 410 objects, 205 TIFFs, not truncated. Listing 259 ms, 110,967 bytes; MeteoGate DBZH 361 ms, RATE 159 ms. HTTP Range request for first 16,384 bytes returned 206 in 98 ms. Content-Range was not visible in logged browser headers, but actual regional decoding succeeded. Measure actual aggregate transfers before production.
- OPERA data metadata declares CC BY 4.0, publisher EUMETNET. Attribute EUMETNET OPERA, product creator and license link https://creativecommons.org/licenses/by/4.0/; distinguish derived forecasts from official observations. Prior discussion identified a recent infrastructure migration around 8 December 2026; verify current documentation before relying on endpoint permanence or retention. The bucket name suggests 24-hour availability; actual retention not independently tested.
- IPMA regional radar and satellite/model alternatives remain candidates, especially for islands. No numerical IPMA endpoint was validated in this investigation. pySTEPS is a methodological reference, not a required Python backend.

## Products
| Property | DBZH / CIRRUS | RATE / NIMBUS |
|---|---|---|
| Meaning | Maximum reflectivity composite (dBZ) | Instantaneous rain rate (mm/h) |
| Creator | Meteo France | GeoSphere Austria |
| Grid | 3800 × 4400 | 1900 × 2200 |
| Pixel spacing | 1000 m | 2000 m |
| Nominal cadence | 5 min | 15 min |
| v1.3 observation UTC | 10:10 | 10:00 |
| Publication UTC | 10:14:26 | 10:12:02 |
| Publication delay | 4 min 26 s | 12 min 2 s |
| HDF5 compressed size | 3,307,847 bytes | 1,664,833 bytes |

Earlier DBZH delays ~4m13–18s; earlier RATE example 13m43s. These are observations, not SLAs. Display observation age separately from publication time; DBZH metadata for 10:10 spans 10:00:01–10:10:00. Some DBZH input volumes are already postprocessed by Meteo France using Lucas–Kanade advection (metadata spells Lukas-Canade, pySTEPS 1.5.0). This does not make the composite a future forecast. DBZH is the proposed motion input because of cadence and resolution; RATE provides a slower intensity cross-check. Reflectivity is not itself surface rainfall. RATE metadata gives Z–R coefficients a=200, b=1.6; optional approximate conversion R=(10^(dBZ/10)/200)^(1/1.6), with uncertainty and no conversion of missing/undetect sentinels. Do not treat it as exact rain rate.

## Projection and grid
GeoTIFF custom Lambert azimuthal equal-area (LAEA), not a standard EPSG code. GeoKeys: model type 1, raster type 1 (pixel is area), projected/geographic CRS 32767, coordinate transform 10, ellipsoid 7030 (WGS84), units 9001 (metres), centre 55°N, 10°E, false easting 1950000, false northing -2100000.

```text
+proj=laea +lat_0=55 +lon_0=10 +x_0=1950000 +y_0=-2100000 +ellps=WGS84 +units=m +no_defs
```

GeoTIFF bbox approximately [0,-4400000,3800000,0]; actual origin [-0.00027143186889588833,-0.00008760811761021614]. Resolution [1000,-1000] or [2000,-2000]. Transform WGS84 [longitude,latitude] with proj4; column=floor((x-originX)/dx), row=floor((y-originY)/dy), where dy is negative. Check bounds before reading. Reject unsupported rotated grids. HDF5 `where` has same projection, dimensions and scales; corners LL (31.7462153,-10.4345768), LR (31.9876503,29.4210386), UL (67.0228328,-39.5357864), UR (67.6210371,57.8119648), listed as lat,lon. Validate corner transforms, row orientation and pixel-centre convention independently; HDF5 diagnostic explicitly only checked shape before sampling. Matching samples strongly corroborate decoding but do not alone prove absolute geographic alignment.

## Encoding and quality
Both TIFF bands Float32 (SampleFormat 3, BitsPerSample 32), DEFLATE compression 8, 512×512 tiles. Band 0 is DBZH or RATE; band 1 quality1 (`pl.imgw.quality.qi_total`).

| State | TIFF band 0 | HDF5 dataset1/data1 |
|---|---|---|
| Undetect | NaN | -8888000 |
| No data | -9999000 | -9999000 |
| Numerical observation | finite non-sentinel | raw × gain + offset |

HDF5 gain=1, offset=0 for both tested products. TIFF metadata explicitly declares `undetect=nan`, `_FillValue=-9.999e+06`. Preserve states separately (e.g. typed values plus mask); never collapse missing into zero. Undetect means no detectable echo/rain, not proof of absolutely dry ground or guaranteed radar coverage. Zero dBZ and negative dBZ are legitimate numerical reflectivity. Quality is not a calibrated probability. DBZH quality was missing for undetect pixels, while RATE often had finite quality for the same condition. Do not discard all DBZH undetect solely because quality is missing; investigate product-specific quality semantics. JSON reports must encode NaN as a string or explicit state, not implicit null.

## Test evidence — v1.3
Latest report: `Portugal-radar-diagnostic (1).json`, started 2026-12-10 10:19:16 UTC. Both products independently sampled through GeoTIFF and HDF5. DBZH and RATE frames differ by ten minutes; do not compare intensity as simultaneous measurements.

| Site | Lat, lon | DBZH pixel col,row | HDF5 DBZH / RATE |
|---|---|---|---|
| Matosinhos | 41.18,-8.70 | 388,3432 | undetect / undetect |
| Nazaré | 39.60,-9.07 | 317,3593 | undetect / undetect |
| Santa Cruz | 39.14,-9.38 | 280,3636 | undetect / undetect |
| Carcavelos | 38.68,-9.34 | 271,3686 | undetect / undetect |
| Lagos | 37.10,-8.67 | 289,3871 | undetect / undetect |
| Atlantic 50 km west | 39.14,-9.96 | 231,3622 | undetect / undetect |
| Atlantic 100 km west | 39.14,-10.54 | 182,3608 | undetect / undetect |
| Lisbon inland | 38.80,-9.10 | 294,3679 | undetect / undetect |
| Faro inland | 37.10,-7.95 | 352,3887 | undetect / undetect |
| Paris | 48.86,2.35 | 1389,2752 | 21 dBZ / 0.14 mm/h |
| Berlin | 52.52,13.40 | 2180,2370 | undetect / undetect |
| Madrid | 40.42,-3.70 | 785,3607 | undetect / undetect |
| Far western Atlantic | 38,-12 | 28,3693 | nodata / nodata |

Regional results:
- Santa Cruz 200×200 km DBZH window [180,3536,380,3736]: 40,000 NaN / quality nodata. RATE: 10,000 NaN; 9,919 finite nonzero quality, 81 zero quality. Matosinhos RATE quality ~0.71–0.73.
- Paris DBZH 40,000 pixels: 39,397 finite (including 259 zeros), 603 NaN; range -5.5 to 50 dBZ. RATE 10,000 pixels: 5,291 finite / finite quality, 4,647 NaN / finite quality, 62 NaN / zero quality.
- Far Atlantic clipped DBZH window: 23,339 nodata, 2,261 NaN; all quality nodata. RATE: 3,272 nodata / zero quality, 3,128 NaN / finite quality.
- Madeira (Funchal, Porto Santo), Azores (São Miguel, Terceira, Flores), North and Central Atlantic test points outside grid. Mainland and near Atlantic inside grid does not guarantee effective radar coverage. DBZH node list includes ptfar and ptlis; RATE list also includes island stations in earlier reports, but that does not establish island coverage in this composite.
- Two initial `TypeError: "" cannot be parsed as a URL` entries in v1.3; primary tests still succeeded. Investigate diagnostic initialization. RATE test appears duplicated in report; do not count as independent evidence.

## Diagnostic development history
- v1.0: discovery, HTTP range gate, sample points; failed on unrecognized custom CRS.
- v1.1: constructed LAEA from GeoKeys; geographic reads worked, but JSON reported NaN as null. All sampled Portuguese pixels appeared null. Earlier backup failed consistently.
- v1.2: automated latest DBZH/RATE selection, preserved nonfinite values, added European controls and 200 km regional sampling, TIFF metadata logging.
- v1.3: both bands, joint state statistics, HDF5 independent decoder and sentinel validation. Latest report establishes encoding and positive controls. Actual source and report are included in companion archive. Previous versions retained for reproducibility.
- GeoTIFF.js 2.1.3 and proj4 2.12.1 used in earlier diagnostics; inspect v1.3 source for exact current dependency URLs and HDF5 implementation. Earlier remote reader used `GeoTIFF.fromUrl(url,{allowFullFile:false,blockSize:16384,cacheSize:32})`. Keep pinned dependencies and test service worker/cache behavior when moving to PWA. No live desktop or hosted-origin test yet.

## Historical plan for v1.4 (retained for traceability)
Do not start by integrating into Praias. Create standalone HTML, ZIP for handoff, single Run button, downloadable JSON report. Reuse working v1.3 acquisition and classification. Fix initialization errors and duplicate runs. Proposed scope (not yet implemented):
1. Select six newest consecutive DBZH frames (~25 minutes between oldest and newest), explicitly report gaps, timestamps, ages and latency. Include RATE latest separately. Use UTC and a bounded retry policy; no rapid polling.
2. Crop a mainland Portugal plus upstream Atlantic region. Determine projected bounding box from geographic corners and edge samples; include enough margin for incoming systems. Start with a smaller Santa Cruz region on mobile if necessary. Do not read whole European raster for every frame. Verify actual coverage mask and distinguish out-of-grid, nodata, undetect and detected.
3. Display actual raster on canvas with a geographic outline or validated map overlay, timestamp and legend. Animate frames with play/pause and scrub. Distinct missing coverage (e.g. hatch/grey) and undetect (transparent); use readable intensity scale. Automatically identify active precipitation for a positive control even when Portugal is dry.
4. Log per-frame elapsed time, tile/window dimensions, counts, bytes transferred where measurable, errors, cache behavior, estimated typed-array memory and device/browser. Resource Timing may hide cross-origin transfer sizes; label estimates vs measured bytes. Use bounded concurrency, release buffers, avoid duplicating arrays, and test repeated runs. A 200×200 two-band Float32 window is 320 KB decoded; six such frames ~1.92 MB excluding tile/cache overhead. Full DBZH single band ~66.9 MB decoded, both bands ~133.8 MB, so avoid full-grid allocations in production. HDF5 full-file compressed size is not decoded memory size.
5. Independently validate projection with known coastline/radar features and HDF5 corner transforms; compare TIFF/HDF5 at matching times and coordinates. Test during real Portuguese rain against IPMA imagery and, where available, observations. Test hosted GitHub Pages HTTPS, iOS Safari/Edge and desktop; local file:// success does not guarantee hosted CORS or offline caching.

## Original nowcast design (partially implemented; see update below)
Use consecutive DBZH crops, estimate translation by normalized cross-correlation/block matching as a simple baseline, then consider local optical flow (Lucas–Kanade or other robust method) if warranted. Mask missing data; use precipitation features and adequate overlap; handle dry scenes, weak texture, growth/decay, splitting, coastal coverage and implausible velocities. Estimate motion from multiple frames rather than trusting one pair. Advect last observed field with bilinear sampling or another tested scheme, preserving masks. Convert target lead time relative to observation timestamp, not fetch time. Provide five-minute target forecasts with expected arrival/departure and intensity bands only when supported. Avoid claiming precise probability until calibrated; distinguish no echo from unavailable/low confidence. Fall back to Open-Meteo model forecasts explicitly labelled as such, especially islands and stale/failed radar.

Validate by replaying past sequences: predict +5/+10/+15/+30/+45/+60 minutes and compare with withheld future radar frames. Compare persistence baseline and motion models using categorical hit/miss/false alarm, CSI, timing error, intensity error and coverage; use neighborhood verification for displacement. Validate surface rainfall separately with independent observations if available. Define thresholds and acceptable skill after data collection, not arbitrarily. Do not promise reliable minute-level onset or a particular horizon before testing.

## Historical v1.3 acceptance gates (superseded by current status below)
Confirmed: free anonymous primary access; browser discovery; HTTP 206; custom CRS construction; numerical TIFF and HDF5 reads; explicit sentinel metadata; positive Paris and missing offshore controls; mainland in-grid; islands outside grid.
Open: independent absolute geolocation, Portuguese wet-event validation, product quality semantics, full regional throughput and memory, six-frame acquisition/animation, motion estimation, forecast verification, hosted PWA compatibility, island alternative, backup access, long-term endpoint stability and usage terms beyond embedded license.

Historical instruction (superseded): Read this handoff, inspect the included v1.3 HTML and JSON, then build only the standalone v1.4 regional sequence prototype. Preserve existing project code untouched. Return a ZIP with HTML and instructions, plus document any untested assumptions. No need to repeat the already successful basic decoding tests except as regression checks.


# Current update — v1.4 and v1.5 (10 December 2026)

## Regional sequence acquisition (implemented and tested)
Both versions ran on iPhone Edge. v1.4 obtained six DBZH observations 10:00–10:25 UTC; v1.5 obtained 10:05–10:30 UTC, all five minutes apart. Inventory handles current and previous UTC date and pagination. Canvas animation, scrub, quality toggle, city markers, automatic selection of an active European control from six city windows are implemented. The control search is not exhaustive. Coastline alignment is not yet independently validated. Paris was selected in both runs. v1.5 acquisition took 3427 ms versus 4021 ms for v1.4; both retained 28,939,968 bytes of raster arrays (not peak browser memory). Motion processing time was not supplied in pasted diagnostics. Actual network bytes are unknown (Resource Timing transfer fields null); object sizes are not transferred bytes.

Portugal + Atlantic DBZH window [0,3201,639,4046], 639×845 pixels, clipped from [-73,3201,639,4046]. Every frame had 136,557 nodata pixels; 403,259–403,398 undetect pixels across both runs. Finite echoes 0–139, all extremely weak (-32 to -24 dBZ); no echoes at 15 dBZ. Stable missing count suggests a stable mask but does not establish identical pixel locations or actual surface coverage. RATE 10:15 window [0,1600,320,2023]: 110,493 undetect, 24,867 nodata, zero detected; quality finite for all 135,360 pixels, 25,044 zero. Do not equate finite quality with valid rainfall. Paris 201×201 DBZH window [1289,2652,1490,2853], no nodata, maxima 47–50 dBZ. Portugal remains dry according to user; a wet Portuguese case is still required.

Publication delays for v1.5 DBZH 10:05 through 10:30: 253, 266, 1017, 717, 416, 268 seconds. RATE 10:15 delay 722 seconds. Latest DBZH age ~8.46 minutes. Publication is variable; a forecast 15 minutes from now with an eight-minute-old observation needs 23 minutes of extrapolation. Do not use retrieval time as observation time.

## Motion implementation v1.5
Implemented in the companion v1.5 source. Threshold default 15 dBZ (UI alternatives 5 and 25). Transform finite echo >= threshold to min(60,v)-threshold+1, weaker and undetect to zero, nodata/invalid to NaN. Match uses uncentered normalized dot product (cosine similarity, not Pearson correlation), integer shifts ±12 pixels, global stride 4, local stride 3, 40-pixel block spacing, local score cutoff .45; minimum 20 paired samples and 8 active source samples. Skip pairs with fewer than 30 active pixels in latest frame or mismatched grid/cadence. Local inverse-distance weighted vectors within 80 pixels, global fallback. Nearest-neighbor backward advection, evaluation interior 12-pixel margin. Quality not used as filter. Compare persistence, global and local against next held-out frame. Signal MAE is on transformed thresholded signal, not raw dBZ or rain rate. Small best/second-best margins mean high similarity alone is not reliable confidence. Five global shifts (dx,dy): (6,4),(6,3),(6,3),(6,4),(6,3); speeds 86.15,80.13,80.13,86.15,80.13 km/h; bearings toward 117.71,110.54,110.54,117.71,110.54 degrees. Mean speed 82.54 km/h. Mean similarity ~0.968. Local vectors vary, including zero and near 120 km/h. Search radius is a per-axis bound, not a radial speed cap.

## Held-out five-minute results
Four overlapping temporal tests in one Paris weather event, each 31,329 evaluated pixels per method, zero excluded. Last pair has no subsequent truth frame. Not independent meteorological events. Threshold 15 dBZ is an echo criterion, not verified surface rain.

| Target UTC | Persistence CSI | Global CSI | Local CSI |
|---|---:|---:|---:|
| 10:15 | 0.827908 | 0.908759 | 0.904851 |
| 10:20 | 0.847202 | 0.904108 | 0.903101 |
| 10:25 | 0.814577 | 0.906733 | 0.900434 |
| 10:30 | 0.821549 | 0.907177 | 0.905008 |

| Mean metric | Persistence | Global | Local |
|---|---:|---:|---:|
| CSI | 0.827809 | 0.906694 | 0.903348 |
| POD | 0.910602 | 0.944093 | 0.943280 |
| FAR | 0.098955 | 0.041759 | 0.044561 |
| Signal MAE | 2.986147 | 1.520951 | 1.530479 |

Global beats persistence in all four tests, and slightly beats local on CSI. Retain global as baseline; do not assume local is always worse. Improvement is about 7.9 percentage points CSI and 49% transformed signal MAE reduction. These are retrospective echo predictions, not operational forecast accuracy. No multi-horizon or surface rainfall verification yet.

## Numerical replay format
`opera-sequence.radar`: verified 1,943,829 bytes; format OPERA sequence v1, little-endian. First four bytes uint32 LE header length (4577), then UTF-8 JSON header, then per frame band 0 and band 1 contiguous Float32 LE arrays. Header frames contain entry metadata and bandBytes (161604 each); each band 201×201, 40401 pixels. Six Paris frames 10:05–10:30 UTC. File length matches header and payload exactly. Preserve NaN and -9999000. No Portugal arrays in this export. The included v1.3 JSON is the original full report; v1.4/v1.5 results above are transcribed from pasted logs, not separate original JSON files. No raw v1.4 sequence was supplied.

## Next deliverable v1.6 — offline replay and optimization
Do not repeat acquisition or require Bill to run more phone tests before offline development. Use the Paris binary and v1.5 source from the companion handoff. Reproduce v1.5 baseline first, including mask and evaluation bounds. Compare subpixel refinement, bilinear backward advection, temporal smoothing using only preceding observations, robust local/global hybrid and confidence measures (texture, support, peak ambiguity, consistency). Compare thresholds 10/15/20/25/30 dBZ. Evaluate +5/+10/+15/+20 min only where enough preceding frames and withheld truth exist; six frames permit very few long-horizon tests. Use common valid evaluation domains for comparisons and report excluded pixels, lead time and sample counts. Do not tune and claim independent validation on the same sequence. Collect additional events and longer sequences for 30–60 minute testing, including Portuguese frontal and convective cases. Consider synthetic translations and missing-mask tests for sign, interpolation and boundary correctness. Export reproducible results and runtime/memory metrics. Keep standalone prototype separate from Praias and Atmora until validated.

## Current acceptance gates and resume instruction
Completed: anonymous data access, iPhone local browser acquisition, TIFF/HDF5 sentinel validation, regional extraction, six-frame animation, binary export, initial global/local motion and five-minute retrospective verification. Pending: independent projection/coastline verification, Portuguese wet events and coverage boundaries, island alternatives, quality interpretation, hosted-origin testing, transfer/peak memory measurements, robust multi-horizon prediction, location-specific onset/cessation, calibration, fallback and production integration. Backup endpoint remains unverified. No paid services or backend required by current prototype. Resume by reading this document and v1.5 source, then replaying the companion binary offline; do not modify existing PWA code. Preserve source attribution and distinguish derived forecasts from observations.

## Atmora handoff — numerical radar and future Praias map

Open the standalone Atmora checkout, currently named `ipma-radar`, and review `src/js/radarService.js`, `src/js/radarMap.js`, `src/js/radarPlayback.js`, `src/js/app.js` and `docs/registration.md`. The current radar retrieves rendered IPMA PNGs and applies the intensity filter to the image. Keep the existing Leaflet map, timestamped playback and satellite products. Start with a standalone comparison in Atmora while the operational radar remains available.

The immediate goal is a rain overlay that avoids distracting weak echoes along the Portuguese coast and still shows meaningful light precipitation. Decode numerical OPERA grids and apply the display threshold before assigning colours to the Leaflet overlay. Try **NIMBUS surface rain rate** (mm/h) for the default Radar view and **CIRRUS maximum reflectivity** (dBZ) for faster radar playback and separate nowcasting experiments. Keep the display filter independent of the nowcasting input. Preserve the difference between undetect, no data and values hidden by the display threshold. Label frames with their observation time and keep source attribution visible. [EUMETNET products](https://www.eumetnet.eu/observations/) · [NIMBUS product sheet](https://www.eumetnet.eu/wp-content/uploads/2024/06/NIMBUS_datasheet_composites_1.0_13062024.pdf#page=6)

Compare the current IPMA view and both numerical products on a dry coastal day with clutter, a drizzle day and a rain band moving ashore. Compare candidate thresholds and quality filters against the same cases before choosing a default. A **Show weak returns** option in standalone Atmora can make that comparison easy. Check coastline alignment independently after transforming the OPERA grid to the map projection. Test the hosted origin and iPhone playback. Record observation age, time to first frame, memory and playback responsiveness. If loading history delays the first frame, prioritize the newest image and leave the currently displayed frame visible with its own observation time until the replacement is ready.

Bring the map into Praias once the numerical layer reads clearly on those cases, aligns with the coast and plays smoothly on the phone. The proposed entry point is a **Map** button near the top of the Dashboard or within Live Sky. Open centered on the selected beach with **Clouds** and **Radar**, an observation timestamp and basic playback. Keep product and threshold controls in standalone Atmora. The observed radar map can ship independently of a forecast layer.

The first Atmora review can proceed from this handoff. Reproducing the v1.5 motion baseline requires the **v1.5 prototype source** and the **Paris `opera-sequence.radar` binary**. The v1.3 diagnostic JSON is useful if decoding or coverage needs to be revisited.

## Atmora coastal radar lab — 11 December 2026

Open [the standalone lab](../labs/radar/index.html) with Live Server and select **Load comparison**. Switch between CIRRUS reflectivity, NIMBUS rain rate, and the rendered IPMA image on the same Leaflet map. With the target field blank, the lab matches around the newest available NIMBUS observation. To compare a particular event, enter a target in UTC from the last 24 hours. The lab selects the nearest available frame per feed within 15 minutes of the target and reports each observation time, age at load, and offset from the target.

### Registration and dry-weather check

- The lab reprojects the OPERA grids from LAEA to Web Mercator and outlines the original source cell on selection. For the tested CIRRUS frame, the four HDF5 reference corners agreed with the GeoTIFF grid to within one metre. The Cabo da Roca visual spot check passed. The marker centre fell inside the outlined cell near a corner, and the cell covered both land and sea.
- During the dry high-pressure spell, the operator observed **inland clutter on IPMA**. CIRRUS and NIMBUS looked clear at the tested thresholds. All three frames were shown as 21 minutes old. This was one dry comparison. Coastal clutter and wet-weather detection remain open.
- **Show values below threshold in gold** makes suppressed OPERA values visible, and **Show coverage gaps** displays the no-data and outside-grid masks. The offshore shape inspected in CIRRUS was no data on the inside and undetect on the outside. Undetect reports the product's detection state and does not establish that the sea surface was dry.

### Independent feed freshness

At **11:24:46 UTC on 11 December 2026**, each feed was checked for its newest independently available observation. OPERA statistics use the preceding 24 hours of GeoTIFF objects in the S3 inventory. The IPMA sample consists of 13 PNGs from 10:20 through 11:20 UTC. The lag column uses the server's `Last-Modified` timestamp minus observation time as a proxy for publication delay.

| Feed | Newest observation (UTC) | Age at check | Median server timestamp lag | Sample |
|---|---|---|---|---:|
| CIRRUS | 11:20 | 4 min 46 sec | 4 min 45 sec | 288 |
| IPMA | 11:20 | 4 min 46 sec | 3 min 2 sec | 13 |
| NIMBUS | 11:00 | 24 min 46 sec | 12 min 3 sec | 95 |

CIRRUS lag reached **15 min 14 sec at the 90th percentile**. The newest CIRRUS and IPMA observations were each 20 minutes fresher than the newest NIMBUS observation at the check. The lab's 21-minute age reading described the matched comparison set around NIMBUS's 11:00 frame. These measurements describe the sampled period. [OPERA data access](https://eumetnet.github.io/openradardata-documentation/1-ORD-API-overview/) · [IPMA 11:20 PNG](https://www.ipma.pt/resources.www/transf/radar/por/pcr-2026-12-11T1120.png)

### Remaining checks

Compare matched frames during confirmed light rain or drizzle and while a rain band moves ashore. Keep the thresholds fixed for the initial comparison and inspect any missing returns to distinguish below-threshold values, undetect and no data. Select the default product and threshold after the wet checks. Hosted-origin and iPhone performance measurements remain pending. The Atmora and Praias production radar layers are outside this lab.
