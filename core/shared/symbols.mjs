// Original monochrome strokes on a 24-unit grid. The picker and Excalidraw
// use the same paths. Every placed symbol is native, with no font or file.
const box = (x, y, w, h) => [x,y, x+w,y, x+w,y+h, x,y+h, x,y];
const ring = (x,y,rx,ry=rx) => Array.from({length:25}, (_,i) => {
  const a = i * Math.PI / 12;
  return [x + rx * Math.cos(a), y + ry * Math.sin(a)].map(n => Math.round(n*100)/100);
}).flat();
const cube = [12,2, 22,7, 22,17, 12,22, 2,17, 2,7, 12,2];
const cylinder = [ring(12,5,9,3), [3,5, 3,19, 5,21, 9,22, 15,22, 19,21, 21,19, 21,5]];
const screen = box(2,3,20,14);
const chip = box(5,5,14,14);
const shield = [12,2, 21,6, 20,14, 17,19, 12,22, 7,19, 4,14, 3,6, 12,2];
export const symbols = {
  server: ["Server", box(2,3,20,8), box(2,13,20,8), [5,7,7,7], [5,17,7,17]],
  vm: ["Virtual machine", screen, box(7,6,10,8), [12,17,12,21], [7,21,17,21]],
  container: ["Container", cube, [2,7,12,12,22,7], [12,12,12,22]],
  cluster: ["Cluster", box(9,2,6,6), [12,8,12,12,5,12,5,16], [12,12,19,12,19,16], box(2,16,6,6), box(16,16,6,6)],
  gpu: ["GPU", box(1,5,22,13), ring(9,11.5,4), [16,10,20,10], [16,13,20,13], [5,18,5,21,15,21,15,18]],
  router: ["Router", ring(12,12,10), [5,12,19,12,16,9], [19,12,16,15], [12,19,12,5,9,8], [12,5,15,8]],
  switch: ["Switch", box(1,6,22,12), ...[4,9,14,19].map(x => box(x,10,2,4))],
  firewall: ["Firewall", box(2,3,20,18), [2,9,22,9], [2,15,22,15], [12,3,12,9], [7,9,7,15], [17,9,17,15], [12,15,12,21]],
  balancer: ["Load balancer", [2,12,8,12,15,4,22,4,19,1], [22,4,19,7], [8,12,22,12,19,9], [22,12,19,15], [8,12,15,20,22,20,19,17], [22,20,19,23]],
  vpn: ["VPN", box(5,10,14,11), [8,10,8,6,9,4,12,3,15,4,16,6,16,10], [12,14,12,17]],
  database: ["Database", ...cylinder, [3,12,6,14,12,15,18,14,21,12]],
  storage: ["Object storage", [2,4,22,4,19,20,12,22,5,20,2,4], [3,8,12,10,21,8], [8,14,16,14]],
  disk: ["Disk", [2,14,6,5,18,5,22,14], box(2,14,20,6), [16,17,18,17]],
  cache: ["Cache", [14,1,4,14,11,14,10,23,20,10,13,10,14,1]],
  api: ["API", [7,6,1,12,7,18], [17,6,23,12,17,18], [15,3,9,21]],
  service: ["Microservice", cube, ring(12,12,4)],
  web: ["Web app", box(2,3,20,18), [2,8,22,8], [5,5.5,7,5.5], [7,12,17,12], [7,16,13,16]],
  mobile: ["Mobile app", box(6,1,12,22), [10,4,14,4], [11,20,13,20]],
  queue: ["Queue", [1,5,23,5], [1,19,23,19], ...[3,10,17].map(x => box(x,8,4,8))],
  stream: ["Event stream", ...[6,12,18].map(y => [2,y,6,y,10,y-3,14,y+1,18,y-2,22,y-2])],
  webhook: ["Webhook", ring(12,5,3), ring(5,18,3), ring(19,18,3), [11,8,7,15], [8,18,16,18], [17,15,14,8]],
  identity: ["Identity", ring(12,7,5), [3,22,4,17,7,15,12,14,17,15,20,17,21,22]],
  security: ["Security", shield, [8,12,11,15,16,9]],
  key: ["Key", ring(7,8,5), [11,11,21,21,23,19], [17,17,20,14]],
  cloud: ["Cloud", [6,19,3,18,1,15,2,11,5,9,7,9,8,6,11,4,15,4,18,6,19,10,21,11,23,14,22,17,19,19,6,19]],
  internet: ["Internet", ring(12,12,10), ring(12,12,5,10), [2,12,22,12]],
  model: ["AI model", chip, [9,14,12,9,15,14], ...[9,15].flatMap(i=>[[i,2,i,5],[i,19,i,22],[2,i,5,i],[19,i,22,i]])],
  vector: ["Vector DB", ...cylinder, [7,16,11,11,15,16,18,11]],
  bank: ["Bank", [1,9,12,2,23,9,1,9], [3,19,21,19], [1,22,23,22], ...[5,12,19].map(x=>[x,9,x,19])],
  wallet: ["Wallet", box(2,6,19,15), [2,6,17,2,17,6], box(14,11,9,5)],
  chain: ["Blockchain", box(1,8,9,8), box(14,8,9,8), [6,12,18,12]],
  ledger: ["Ledger", box(3,2,18,20), [8,2,8,22], ...[7,12,17].map(y=>[11,y,17,y])],
};

export const validSymbol = key => typeof key === "string" && Object.hasOwn(symbols, key);
export const symbolOf = el => el?.customData?.m4rk?.symbol || el?.customData?.m4rkSymbol;
export const isStroke = el => el?.customData?.m4rkStroke === true;

export function symbolLines(key, x, y, color) {
  return symbols[key].slice(1).map(path => {
    const points = [];
    for (let i = 0; i < path.length; i += 2)
      points.push([(path[i] - path[0]) * 1.25, (path[i+1] - path[1]) * 1.25]);
    const span = axis => Math.max(...points.map(p=>p[axis])) - Math.min(...points.map(p=>p[axis]));
    return { type: "line", x: x + path[0]*1.25, y: y + path[1]*1.25, points,
      width: span(0), height: span(1), strokeColor: color, strokeWidth: 2, roughness: 0,
      roundness: null, startArrowhead: null, endArrowhead: null };
  });
}
