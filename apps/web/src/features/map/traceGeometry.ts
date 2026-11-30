const earthRadiusMeters = 6_371_008.8;

function distanceBetweenCoordinates(a: number[], b: number[]) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeA = radians(a[1]);
  const latitudeB = radians(b[1]);
  const deltaLatitude = latitudeB - latitudeA;
  const deltaLongitude = radians(b[0] - a[0]);
  const haversine = Math.sin(deltaLatitude / 2) ** 2 + Math.cos(latitudeA) * Math.cos(latitudeB) * Math.sin(deltaLongitude / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.sqrt(haversine));
}

export function clipLineByDistance(coordinates: number[][], startMeters: number, endMeters: number) {
  if (coordinates.length < 2 || !Number.isFinite(startMeters) || !Number.isFinite(endMeters) ||
    coordinates.some(point => point.length < 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) return null;

  const cumulative = [0];
  for (let index = 1; index < coordinates.length; index++) {
    cumulative.push(cumulative[index - 1] + distanceBetweenCoordinates(coordinates[index - 1], coordinates[index]));
  }

  const total = cumulative.at(-1) ?? 0;
  const start = Math.max(0, Math.min(total, startMeters));
  const end = Math.max(start, Math.min(total, endMeters));
  if (end - start < 0.1) return null;

  const pointAt = (distance: number) => {
    const next = cumulative.findIndex((value, index) => index > 0 && value >= distance);
    const segment = next < 0 ? coordinates.length - 2 : next - 1;
    const segmentLength = cumulative[segment + 1] - cumulative[segment];
    const fraction = segmentLength > 0 ? (distance - cumulative[segment]) / segmentLength : 0;
    return [
      coordinates[segment][0] + (coordinates[segment + 1][0] - coordinates[segment][0]) * fraction,
      coordinates[segment][1] + (coordinates[segment + 1][1] - coordinates[segment][1]) * fraction,
    ];
  };

  const clipped = [pointAt(start)];
  for (let index = 1; index < coordinates.length - 1; index++) {
    if (cumulative[index] > start && cumulative[index] < end) clipped.push(coordinates[index].slice(0, 2));
  }
  clipped.push(pointAt(end));
  return clipped;
}
