import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import LineString, MultiLineString, Point
from math import sin, cos, asin, sqrt, radians

# ── Helpers ──────────────────────────────────────────────────────────────────

def chaikin(coords, iterations=1):
    arr = np.array(coords)
    for _ in range(iterations):
        if len(arr) < 3:
            continue
        result = [arr[0]]
        for i in range(len(arr)-1):
            a, b = arr[i], arr[i+1]
            result.extend([a + 0.25*(b-a), a + 0.75*(b-a)])
        result.append(arr[-1])
        arr = np.array(result)
    return arr

def smooth_geom(geom):
    if geom.geom_type == 'LineString':
        return LineString(chaikin(geom.coords, 1))
    elif geom.geom_type == 'MultiLineString':
        return MultiLineString([LineString(chaikin(g.coords, 1)) for g in geom.geoms])
    return geom

def haversine_dist(a, b):
    """Metres between two (lon, lat) tuples."""
    R = 6371000
    dlat = radians(b[1] - a[1])
    dlon = radians(b[0] - a[0])
    lat1 = radians(a[1])
    lat2 = radians(b[1])
    s = sin(dlat/2)**2 + cos(lat1)*cos(lat2)*sin(dlon/2)**2
    return 2 * R * asin(sqrt(s))

def sample_every(coords, interval):
    """Yield interpolated (lon, lat) points every `interval` metres along a line."""
    if len(coords) < 2:
        return
    acc = 0.0
    yield coords[0]
    for i in range(1, len(coords)):
        seg = haversine_dist(coords[i-1], coords[i])
        acc += seg
        while acc >= interval:
            frac = 1 - (acc - interval) / seg
            yield [
                coords[i-1][0] + (coords[i][0] - coords[i-1][0]) * frac,
                coords[i-1][1] + (coords[i][1] - coords[i-1][1]) * frac,
            ]
            acc -= interval

def longest_line(geom):
    """Return the longest continuous coordinate array from a geometry."""
    if geom.geom_type == "LineString":
        return list(geom.coords)
    if geom.geom_type == "MultiLineString":
        parts = [list(g.coords) for g in geom.geoms if len(g.coords) > 0]
        if not parts:
            return None
        return max(parts, key=len)
    return None


# ── Pipeline ─────────────────────────────────────────────────────────────────

# 1. Lees het vectorbestand in
gdf = gpd.read_file("dieptelijnen_50cm.geojson")

# 2. Filter op 2m of 5m intervallen
gdf_2m = gdf[gdf["contour"] % 2 == 0]
gdf_5m = gdf[gdf["contour"] % 5 == 0]

# 3. Sla gefilterde data op als GPKG (behoudt projectie EPSG:28992)
gdf_2m.to_file("dieptelijnen_2m.gpkg", driver="GPKG")
gdf_5m.to_file("dieptelijnen_5m.gpkg", driver="GPKG")

# 4. Maak een webvriendelijke versie voor de frontend:
#    - Alleen onderwatercontouren (contour < 0)
#    - Simplificeer (Douglas-Peucker, 7m tolerantie)
#    - Smooth (Chaikin corner-cutting, 1 iteratie)
#    - Herprojecteer naar WGS84 (EPSG:4326)
gdf_web = gdf_5m[gdf_5m["contour"] < 0].copy()
gdf_web["geometry"] = gdf_web.geometry.simplify(tolerance=7)
gdf_web["geometry"] = gdf_web.geometry.apply(smooth_geom)
gdf_web = gdf_web.to_crs("EPSG:4326")
gdf_web.to_file("static/dieptelijnen_5m.geojson", driver="GeoJSON")

# 5. Genereer dieptelabels (alleen onderwater, om de 500m)
label_rows = []
for _, row in gdf_web.iterrows():
    contour = row["contour"]
    if contour >= 0:
        continue
    coords = longest_line(row.geometry)
    if coords is None:
        continue
    first = True
    for pt in sample_every(coords, 500):
        if first:
            first = False
            continue
        label_rows.append({"contour": contour, "geometry": Point(pt)})

gdf_labels = gpd.GeoDataFrame(label_rows, crs="EPSG:4326", geometry="geometry")
gdf_labels.to_file("static/dieptelijnen_5m_labels.geojson", driver="GeoJSON")
print(f"Labels: {len(gdf_labels)} point features → static/dieptelijnen_5m_labels.geojson")