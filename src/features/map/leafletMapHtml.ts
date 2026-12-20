import { mapConfig } from './mapConfig';

/** A small Leaflet document hosted inside the native WebView. */
export const leafletMapHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <link rel="stylesheet" href="${mapConfig.leafletCssUrl}" />
  <style>
    html, body, #map { width: 100%; height: 100%; margin: 0; padding: 0; background: #090C10; }
    body { overflow: hidden; }
    .leaflet-container { background: #090C10; font-family: sans-serif; touch-action: none; -webkit-user-select: none; user-select: none; }
    .leaflet-tile-pane { filter: ${mapConfig.tileCssFilter}; }
    .leaflet-top.leaflet-right { top: 12px; right: 12px; transition: top 180ms ease; }
    .leaflet-bar { border: 1px solid #2A3544 !important; border-radius: 12px !important; overflow: hidden; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45) !important; }
    .leaflet-bar a {
      background-color: rgba(17, 22, 30, 0.92) !important;
      color: #F2F5F7 !important;
      border-bottom: 1px solid #1F2833 !important;
      width: 38px !important;
      height: 38px !important;
      line-height: 38px !important;
      font-size: 18px !important;
      font-weight: 700 !important;
    }
    .leaflet-bar a:last-child { border-bottom: none !important; }
    .leaflet-bar a:active { background-color: #18202B !important; color: #B9F36B !important; }
    .leaflet-control-attribution { font-size: 10px !important; color: #9BA7B4 !important; background: rgba(9, 12, 16, 0.82) !important; border-top-left-radius: 8px; padding: 2px 6px !important; }
    .leaflet-control-attribution a { color: #B9F36B !important; }
    .conquerra-player-icon { position: relative; width: 64px; height: 64px; }
    .conquerra-heading-cone { position: absolute; top: -20px; left: 10px; width: 44px; height: 52px; transform-origin: 50% 100%; display: none; background: linear-gradient(180deg, rgba(185, 243, 107, 0.58), rgba(185, 243, 107, 0.08)); clip-path: polygon(50% 0%, 100% 100%, 50% 83%, 0% 100%); }
    .conquerra-player-dot { position: absolute; top: 23px; left: 23px; width: 18px; height: 18px; border: 3px solid #F3FFD9; border-radius: 50%; background: #B9F36B; box-shadow: 0 0 0 7px rgba(185, 243, 107, 0.25), 0 2px 10px rgba(0, 0, 0, 0.65); }
  </style>
</head>
<body>
  <div id="map" aria-label="OpenStreetMap"></div>
  <script src="${mapConfig.leafletJsUrl}"></script>
  <script>
    (function () {
      function send(type, extra) {
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({ type: type }, extra || {})));
        }
      }
      if (!window.L) {
        send('error', { message: 'The map renderer could not be loaded. Check your internet connection and retry.' });
        return;
      }

      var map = L.map('map', {
        dragging: true,
        touchZoom: true,
        doubleClickZoom: true,
        scrollWheelZoom: true,
        zoomControl: false,
        attributionControl: true,
        minZoom: ${mapConfig.minZoom},
        maxZoom: ${mapConfig.maxZoom},
        zoomSnap: 0.5
      }).setView([${mapConfig.initialCenter[0]}, ${mapConfig.initialCenter[1]}], ${mapConfig.initialZoom});
      map.createPane('conquerraTerritories');
      map.getPane('conquerraTerritories').style.zIndex = '350';
      L.control.zoom({ position: 'topright' }).addTo(map);
      map.attributionControl.setPrefix(false);

      var tiles = L.tileLayer('${mapConfig.tileUrl}', {
        attribution: '${mapConfig.tileAttribution}',
        maxZoom: ${mapConfig.maxZoom},
        crossOrigin: true,
        updateWhenIdle: true,
        keepBuffer: 2
      }).addTo(map);
      var marker = null;
      var routeLayer = L.layerGroup().addTo(map);
      var territoryLayers = Object.create(null);
      var tileErrorReported = false;
      var currentHeading = null;

      tiles.on('tileerror', function () {
        if (!tileErrorReported) {
          tileErrorReported = true;
          send('tileError');
        }
      });
      tiles.on('load', function () {
        var recoveredFromTileError = tileErrorReported;
        tileErrorReported = false;
        if (recoveredFromTileError) send('tilesLoaded');
      });

      function applyHeading() {
        if (!marker) return;
        var cone = marker.getElement() && marker.getElement().querySelector('.conquerra-heading-cone');
        if (!cone) return;
        cone.style.display = Number.isFinite(currentHeading) ? 'block' : 'none';
        if (Number.isFinite(currentHeading)) cone.style.transform = 'rotate(' + currentHeading + 'deg)';
      }

      window.ConquerraMap = {
        updatePlayerLocation: function (location) {
          if (!location || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) return;
          var point = [location.latitude, location.longitude];
          if (!marker) {
            marker = L.marker(point, {
              keyboard: false,
              interactive: false,
              icon: L.divIcon({ className: '', html: '<div class="conquerra-player-icon"><div class="conquerra-heading-cone"></div><div class="conquerra-player-dot"></div></div>', iconSize: [64, 64], iconAnchor: [32, 32] })
            }).addTo(map);
          } else {
            marker.setLatLng(point);
          }
          applyHeading();
        },
        centerOn: function (location) {
          if (!location || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) return;
          map.flyTo([location.latitude, location.longitude], ${mapConfig.locationZoom}, { duration: 0.55 });
        },
        setHeading: function (heading) {
          currentHeading = Number.isFinite(heading) ? ((heading % 360) + 360) % 360 : null;
          applyHeading();
        },
        setControlsTopOffset: function (px) {
          var topRight = document.querySelector('.leaflet-top.leaflet-right');
          if (topRight && Number.isFinite(px)) {
            topRight.style.top = Math.max(12, Math.round(px)) + 'px';
          }
        },
        setRoute: function (segments, colors) {
          routeLayer.clearLayers();
          if (!Array.isArray(segments)) return;
          segments.forEach(function (segment, index) {
            if (!Array.isArray(segment) || segment.length < 2) return;
            L.polyline(segment, { color: (Array.isArray(colors) && colors[index]) || '#B9F36B', weight: 5, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
          });
        },
        setTerritories: function (cells) {
          if (!Array.isArray(cells)) return;
          cells.forEach(function (cell) {
            if (!cell || typeof cell.cellId !== 'string' || !Array.isArray(cell.boundary) || cell.boundary.length < 5) return;
            var existing = territoryLayers[cell.cellId];
            if (existing && existing.ownership === cell.ownership && existing.ownerColor === cell.ownerColor) return;
            if (existing) map.removeLayer(existing.group);

            var palette = cell.ownerColor ? { stroke: cell.ownerColor, fill: cell.ownerColor, opacity: 0.78, fillOpacity: 0.17 } : cell.ownership === 'player_owned'
              ? { stroke: '#B9F36B', fill: '#9CD94E', opacity: 0.78, fillOpacity: 0.18 }
              : cell.ownership === 'other_player_owned'
                ? { stroke: '#4DA3FF', fill: '#2F80ED', opacity: 0.78, fillOpacity: 0.17 }
                : { stroke: '#6E8296', fill: '#506478', opacity: 0.45, fillOpacity: 0.11 };
            var group = L.layerGroup();
            if (cell.ownership !== 'unclaimed') {
              L.polygon(cell.boundary, { pane: 'conquerraTerritories', color: palette.stroke, weight: 7, opacity: 0.13, fill: false, interactive: false }).addTo(group);
            }
            var territoryPolygon = L.polygon(cell.boundary, {
              pane: 'conquerraTerritories',
              color: palette.stroke, weight: 1.2, opacity: palette.opacity,
              fillColor: palette.fill, fillOpacity: palette.fillOpacity,
              interactive: true, bubblingMouseEvents: false, smoothFactor: 0.5
            }).addTo(group);
            territoryPolygon.on('click', function () { send('territoryTap', { cellId: cell.cellId }); });
            group.addTo(map);
            territoryLayers[cell.cellId] = { ownership: cell.ownership, ownerColor: cell.ownerColor, group: group };
          });
        }
      };

      map.whenReady(function () { send('ready'); });
      map.on('dragstart', function () { send('userInteraction'); });
      var mapEl = document.getElementById('map');
      if (mapEl) {
        mapEl.addEventListener('touchstart', function (e) {
          if (e.touches && e.touches.length >= 2) send('userInteraction');
        }, { passive: true });
      }
      setTimeout(function () {
        if (!window.L) send('error', { message: 'The map renderer timed out. Check your internet connection and retry.' });
      }, 12000);
    })();
  </script>
</body>
</html>`;
