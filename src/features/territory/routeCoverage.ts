import { cellToBoundary, gridDisk, gridDistance, polygonToCells } from 'h3-js';

import { coordinateToTerritoryCell } from './h3Cells';
import { CLOSED_LOOP_LIMITS, ROUTE_COVERAGE_LIMITS, TERRITORY_H3_RESOLUTION } from './territoryConfig';

export type RouteSample = {
  latitude: number;
  longitude: number;
  timestamp: number;
  accuracy: number;
  trackingSegment: number;
  routeVisible: boolean;
};

export type RouteCellVisit = {
  cellId: string;
  timestamp: number;
  evidence: 'observed' | 'estimated';
  observedAt: number | null;
  trackingSegment: number;
  component: number;
  sequence: number;
  coverageKind: 'route' | 'enclosed';
};

type Point = { x: number; y: number };
type Intersection = { cellId: string; fraction: number };

const EARTH_RADIUS_M = 6_371_000;

function isValidSample(sample: RouteSample) {
  return Number.isFinite(sample.latitude) && Math.abs(sample.latitude) <= 90
    && Number.isFinite(sample.longitude) && Math.abs(sample.longitude) <= 180
    && Number.isFinite(sample.timestamp)
    && Number.isFinite(sample.accuracy) && sample.accuracy >= 0 && sample.accuracy <= ROUTE_COVERAGE_LIMITS.maxCaptureAccuracyM;
}

function metersBetween(a: RouteSample, b: RouteSample) {
  const radians = Math.PI / 180;
  const latitude1 = a.latitude * radians, latitude2 = b.latitude * radians;
  const latitudeDelta = (b.latitude - a.latitude) * radians;
  const longitudeDelta = (b.longitude - a.longitude) * radians;
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function reliableRouteLink(a:RouteSample,b:RouteSample):{eligible:boolean;distanceM:number;elapsedMs:number} {
  const elapsedMs=b.timestamp-a.timestamp, distanceM=metersBetween(a,b);
  const noiseFloor=Math.max(ROUTE_COVERAGE_LIMITS.minimumStepM,Math.min(ROUTE_COVERAGE_LIMITS.maximumNoiseFloorM,(a.accuracy+b.accuracy)*0.15));
  const speed=elapsedMs>0?distanceM/(elapsedMs/1000):Number.POSITIVE_INFINITY;
  return {distanceM,elapsedMs,eligible:a.routeVisible && b.routeVisible && elapsedMs>0 && elapsedMs<=ROUTE_COVERAGE_LIMITS.maxInterpolationGapMs && distanceM<=ROUTE_COVERAGE_LIMITS.maxInterpolationDistanceM && speed<=ROUTE_COVERAGE_LIMITS.maxInterpolationSpeedMps && a.accuracy<=ROUTE_COVERAGE_LIMITS.maxInterpolationAccuracyM && b.accuracy<=ROUTE_COVERAGE_LIMITS.maxInterpolationAccuracyM && distanceM>=noiseFloor};
}

function project(latitude: number, longitude: number, originLatitude: number, originLongitude: number): Point {
  let longitudeDelta = longitude - originLongitude;
  while (longitudeDelta > 180) longitudeDelta -= 360;
  while (longitudeDelta < -180) longitudeDelta += 360;
  const radians = Math.PI / 180;
  return {
    x: EARTH_RADIUS_M * longitudeDelta * radians * Math.cos(originLatitude * radians),
    y: EARTH_RADIUS_M * (latitude - originLatitude) * radians,
  };
}

function pointInPolygon(point: Point, polygon: Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i], b = polygon[j];
    const crosses = (a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

function cross(a: Point, b: Point) { return a.x * b.y - a.y * b.x; }

function intersectionParameters(start: Point, end: Point, edgeStart: Point, edgeEnd: Point): number[] {
  const route = { x: end.x - start.x, y: end.y - start.y };
  const edge = { x: edgeEnd.x - edgeStart.x, y: edgeEnd.y - edgeStart.y };
  const denominator = cross(route, edge);
  if (Math.abs(denominator) < 1e-9) return [];
  const offset = { x: edgeStart.x - start.x, y: edgeStart.y - start.y };
  const routeFraction = cross(offset, edge) / denominator;
  const edgeFraction = cross(offset, route) / denominator;
  if (routeFraction <= 1e-8 || routeFraction >= 1 - 1e-8 || edgeFraction < -1e-8 || edgeFraction > 1 + 1e-8) return [];
  return [routeFraction];
}

function pointToSegmentDistance(point: Point, start: Point, end: Point) {
  const dx=end.x-start.x,dy=end.y-start.y,lengthSquared=dx*dx+dy*dy;
  const t=lengthSquared===0?0:Math.max(0,Math.min(1,((point.x-start.x)*dx+(point.y-start.y)*dy)/lengthSquared));
  return Math.hypot(point.x-(start.x+t*dx),point.y-(start.y+t*dy));
}

function polygonBoundaryClearance(point:Point,polygon:Point[]) {
  let minimum=Number.POSITIVE_INFINITY;
  for(let i=0;i<polygon.length;i+=1)minimum=Math.min(minimum,pointToSegmentDistance(point,polygon[i],polygon[(i+1)%polygon.length]));
  return minimum;
}

function lineInteriorEntry(start: Point, end: Point, polygon: Point[], distanceM: number, accuracyM:number): number | null {
  const fractions = [0, 1];
  for (let i = 0; i < polygon.length; i += 1) {
    fractions.push(...intersectionParameters(start, end, polygon[i], polygon[(i + 1) % polygon.length]));
  }
  fractions.sort((a, b) => a - b);
  const unique = fractions.filter((fraction, index) => index === 0 || Math.abs(fraction - fractions[index - 1]) > 1e-8);
  for (let i = 1; i < unique.length; i += 1) {
    const from = unique[i - 1], to = unique[i];
    const insideLength=(to-from)*distanceM;
    if (insideLength < Math.max(ROUTE_COVERAGE_LIMITS.minimumCrossingLengthM,accuracyM*1.5)) continue;
    const middle = (from + to) / 2;
    const point = { x: start.x + (end.x - start.x) * middle, y: start.y + (end.y - start.y) * middle };
    if (pointInPolygon(point, polygon) && polygonBoundaryClearance(point,polygon)>=accuracyM*0.75) return from;
  }
  return null;
}

/** Returns only cells whose interiors intersect the short, locally projected segment. */
export function intersectedCellsBetweenSamples(startSample: RouteSample, endSample: RouteSample): Intersection[] | null {
  const distanceM = metersBetween(startSample, endSample);
  const meanLatitude = (startSample.latitude + endSample.latitude) / 2;
  if (Math.abs(meanLatitude) >= 85 || distanceM <= 0) return null;
  const startCell = coordinateToTerritoryCell(startSample.latitude, startSample.longitude);
  const endCell = coordinateToTerritoryCell(endSample.latitude, endSample.longitude);
  if (!startCell || !endCell) return null;

  let candidates: string[];
  try {
    const gridSteps = gridDistance(startCell, endCell);
    if (gridSteps > ROUTE_COVERAGE_LIMITS.maxGridDistance) return null;
    candidates = gridDisk(startCell, Math.min(ROUTE_COVERAGE_LIMITS.maxGridDistance, gridSteps + 1));
  } catch {
    // H3 can reject grid traversal near pentagon distortion; fail closed for this estimate.
    return null;
  }

  const start = project(startSample.latitude, startSample.longitude, meanLatitude, startSample.longitude);
  const end = project(endSample.latitude, endSample.longitude, meanLatitude, startSample.longitude);
  const intersections: Intersection[] = [];
  for (const cellId of candidates) {
    try {
      const boundary = cellToBoundary(cellId);
      const polygon = boundary.map(([latitude, longitude]) => project(latitude, longitude, meanLatitude, startSample.longitude));
      const accuracyM=Math.max(startSample.accuracy??0,endSample.accuracy??0);
      const fraction = lineInteriorEntry(start, end, polygon, distanceM,accuracyM);
      if (fraction !== null) intersections.push({ cellId, fraction });
    } catch {
      // Ignore invalid candidate geometry and retain only successfully checked cells.
    }
  }
  return intersections.sort((a, b) => a.fraction - b.fraction || a.cellId.localeCompare(b.cellId));
}

function confidentObservedCell(sample:RouteSample) {
  const cellId=coordinateToTerritoryCell(sample.latitude,sample.longitude);
  if(!cellId)return null;
  try {
    const boundary=cellToBoundary(cellId).map(([latitude,longitude])=>project(latitude,longitude,sample.latitude,sample.longitude));
    return pointInPolygon({x:0,y:0},boundary)&&polygonBoundaryClearance({x:0,y:0},boundary)>=sample.accuracy?cellId:null;
  } catch {return null;}
}

/** Cells with strong evidence of a fix inside them or a reliable segment crossing them. */
export function traceRouteCrossings(samples: RouteSample[]): RouteCellVisit[] {
  const visits: RouteCellVisit[] = [];
  let previous: RouteSample | null = null;
  let component = 0;
  let sequence = 0;

  const addVisit = (cellId: string, timestamp: number, evidence: RouteCellVisit['evidence'], observedAt: number | null, trackingSegment: number) => {
    const last = visits[visits.length - 1];
    if (last && last.cellId === cellId && last.trackingSegment === trackingSegment && last.component === component) {
      if (evidence === 'observed') {
        last.evidence = 'observed';
        last.observedAt = last.observedAt === null ? observedAt : Math.min(last.observedAt, observedAt ?? last.observedAt);
      }
      last.timestamp = Math.min(last.timestamp, timestamp);
      return;
    }
    visits.push({ cellId, timestamp, evidence, observedAt, trackingSegment, component, sequence: sequence++,coverageKind:'route' });
  };

  for (const sample of samples) {
    if (!isValidSample(sample)) {
      previous = null;
      component += 1;
      continue;
    }
    // Stationary/noise fixes are intentionally not path vertices or estimate endpoints.
    if (!sample.routeVisible) { previous=null; component+=1; continue; }

    if (previous && sample.trackingSegment !== previous.trackingSegment) {
      previous = null;
      component += 1;
    }

    let connectedToPrevious = false;
    if (previous) {
      const {eligible:pairIsEligible}=reliableRouteLink(previous,sample);

      if (pairIsEligible) {
        const intersections = intersectedCellsBetweenSamples(previous, sample);
        if (intersections?.length) {
          connectedToPrevious = true;
          for (const intersection of intersections) {
            const timestamp = Math.round(previous.timestamp + (sample.timestamp - previous.timestamp) * intersection.fraction);
            addVisit(intersection.cellId, timestamp, 'estimated', null, sample.trackingSegment);
          }
        }
      }
      if (!connectedToPrevious) component += 1;
    }

    if (sample.routeVisible) {
      const observedCell = confidentObservedCell(sample);
      if (observedCell) addVisit(observedCell, sample.timestamp, 'observed', sample.timestamp, sample.trackingSegment);
    }
    previous = sample;
  }

  return visits;
}

function orientation(a:Point,b:Point,c:Point){return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);}
function onSegment(a:Point,b:Point,p:Point){return Math.abs(orientation(a,b,p))<1e-5&&p.x>=Math.min(a.x,b.x)-1e-5&&p.x<=Math.max(a.x,b.x)+1e-5&&p.y>=Math.min(a.y,b.y)-1e-5&&p.y<=Math.max(a.y,b.y)+1e-5;}
function segmentsIntersect(a:Point,b:Point,c:Point,d:Point){const o1=orientation(a,b,c),o2=orientation(a,b,d),o3=orientation(c,d,a),o4=orientation(c,d,b);return (o1>1e-5&&o2< -1e-5||o1< -1e-5&&o2>1e-5)&&(o3>1e-5&&o4< -1e-5||o3< -1e-5&&o4>1e-5)||onSegment(a,b,c)||onSegment(a,b,d)||onSegment(c,d,a)||onSegment(c,d,b);}
function hasSelfIntersection(points:Point[]){const edgeCount=points.length-1;for(let i=0;i<edgeCount;i+=1)for(let j=i+1;j<edgeCount;j+=1){if(j===i+1||(i===0&&j===edgeCount-1))continue;if(segmentsIntersect(points[i],points[i+1],points[j],points[j+1]))return true;}return false;}
function polygonArea(points:Point[]){let twice=0;for(let i=0;i<points.length-1;i+=1)twice+=points[i].x*points[i+1].y-points[i+1].x*points[i].y;return Math.abs(twice)/2;}

/** Enclosed area is emitted separately from path crossings and only for complete, reliable loops. */
export function captureClosedLoopCells(samples:RouteSample[]):RouteCellVisit[]{
  const components:RouteSample[][]=[];let current:RouteSample[]=[];
  const finish=()=>{if(current.length)components.push(current);current=[];};
  for(const sample of samples){
    if(!isValidSample(sample)||!sample.routeVisible){finish();continue;}
    const previous=current.at(-1);
    if(previous&&(sample.trackingSegment!==previous.trackingSegment||!reliableRouteLink(previous,sample).eligible))finish();
    current.push(sample);
  }
  finish();
  const result:RouteCellVisit[]=[];let sequence=0,loopComponent=0;
  for(const component of components){
    if(component.length<CLOSED_LOOP_LIMITS.minimumPoints)continue;
    const first=component[0],last=component[component.length-1];
    const closureM=metersBetween(first,last),closureLimit=Math.min(CLOSED_LOOP_LIMITS.maximumClosureM,Math.max(3,Math.min(first.accuracy,last.accuracy)*CLOSED_LOOP_LIMITS.maximumClosureAccuracyRatio));
    if(closureM>closureLimit||component.some(point=>point.accuracy>ROUTE_COVERAGE_LIMITS.maxCaptureAccuracyM))continue;
    const meanLatitude=component.reduce((sum,point)=>sum+point.latitude,0)/component.length;
    if(Math.abs(meanLatitude)>=80||Math.max(...component.map(point=>point.longitude))-Math.min(...component.map(point=>point.longitude))>1)continue;
    const polygonSamples=closureM<0.5?component.slice(0,-1):component;
    const projected=polygonSamples.map(point=>project(point.latitude,point.longitude,meanLatitude,first.longitude));
    if(projected.length<CLOSED_LOOP_LIMITS.minimumPoints-1)continue;
    const perimeter=component.slice(1).reduce((sum,point,index)=>sum+metersBetween(component[index],point),closureM);
    if(perimeter<CLOSED_LOOP_LIMITS.minimumPerimeterM||perimeter>CLOSED_LOOP_LIMITS.maximumPerimeterM||hasSelfIntersection([...projected,projected[0]]))continue;
    const area=polygonArea([...projected,projected[0]]);
    if(area<CLOSED_LOOP_LIMITS.minimumAreaM2||area>CLOSED_LOOP_LIMITS.maximumAreaM2)continue;
    const ring=polygonSamples.map(point=>[point.latitude,point.longitude]);ring.push(ring[0]);
    let cells:string[]=[];
    try{cells=polygonToCells([ring],TERRITORY_H3_RESOLUTION);}catch{continue;}
    if(cells.length>CLOSED_LOOP_LIMITS.maximumCells)continue;
    for(const cellId of cells)result.push({cellId,timestamp:first.timestamp,evidence:'estimated',observedAt:null,trackingSegment:first.trackingSegment,component:loopComponent,sequence:sequence++,coverageKind:'enclosed'});
    loopComponent+=1;
  }
  return result;
}

/** Territory coverage combines proven/interpolated route cells with separately validated loop interiors. */
export function traceRouteCoverage(samples:RouteSample[]):RouteCellVisit[]{return [...traceRouteCrossings(samples),...captureClosedLoopCells(samples)];}

/** Unique per-activity cell evidence. An observed fix upgrades an estimated-only visit. */
export function uniqueActivityCellVisits(visits: RouteCellVisit[]): RouteCellVisit[] {
  const unique = new Map<string, RouteCellVisit>();
  for (const visit of visits) {
    const current = unique.get(visit.cellId);
    if (!current) {
      unique.set(visit.cellId, { ...visit });
      continue;
    }
    current.timestamp = Math.min(current.timestamp, visit.timestamp);
    if(visit.coverageKind==='route')current.coverageKind='route';
    if (visit.evidence === 'observed') {
      current.evidence = 'observed';
      current.observedAt = current.observedAt === null ? visit.observedAt : Math.min(current.observedAt, visit.observedAt ?? current.observedAt);
    }
  }
  return [...unique.values()];
}
