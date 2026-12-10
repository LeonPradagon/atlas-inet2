import type { Map as MapLibreMap } from "maplibre-gl";

export function addGlobeSources(instance: MapLibreMap) {
  instance.addSource("atlas-terrain", {
    type: "raster-dem",
    tiles: ["https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png"],
    tileSize: 256,
    maxzoom: 15,
    encoding: "terrarium",
    attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>',
  });
  instance.setTerrain({ source: "atlas-terrain", exaggeration: 1.25 });
  instance.addSource("satellite-imagery", {
    type: "raster",
    tiles: ["atlas-satellite://{z}/{x}/{y}"],
    tileSize: 256,
    maxzoom: 23,
    attribution:
      "Esri, Maxar, Earthstar Geographics, and the GIS User Community",
  });
}
