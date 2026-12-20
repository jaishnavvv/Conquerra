/** Provider settings live here so the tile source can be swapped independently of map UI. */
export const mapConfig = {
  tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // Darken the OSM standard raster tiles in Leaflet instead of using an unlicensed public dark-tile endpoint.
  tileCssFilter: 'invert(1) hue-rotate(180deg) brightness(0.86) contrast(0.9)',
  tileAttribution: '&copy; OpenStreetMap contributors',
  leafletCssUrl: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  leafletJsUrl: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  initialCenter: [0, 0] as const,
  initialZoom: 2,
  locationZoom: 16,
  minZoom: 2,
  maxZoom: 19,
} as const;
