import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
const run = promisify(execFile);
export function matchesAspect(image, ratio) {
  if (!ratio || ratio === "auto") return true;
  const m = String(ratio).match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
  if (!m || !image.width || !image.height) return false;
  return Math.abs(image.width / image.height / (Number(m[1]) / Number(m[2])) - 1) <= 0.1;
}
export async function recognizeImage(file, script) {
  const { stdout } = await run(path.join(process.env.SystemRoot || "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", script, "-ImagePath", file], { windowsHide: true, timeout: 45e3, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" });
  return JSON.parse(stdout.replace(/^\uFEFF/, ""));
}
const clean = (value) => String(value || "").normalize("NFKC").replace(/\s/g, "");
// OCR can miss the serial column on dark/dense grids. Confirm every price row
// against the current copy, at distinct vertical positions, before accepting a fallback.
export function matchedPriceRows(ocr, task) {
  const cells=task.exactText.split(/\r?\n/).map(l=>l.replace(/^[|｜]|[|｜]$/g,'').split(/[|｜\t]/).map(clean));
  const header=cells.find(c=>c[0]==='序号');
  if(!header || header.at(-1)!=='区间')return 0;
  const expected=cells.filter(c=>c.length===header.length&&/^\d+$/.test(c[0])).map(c=>c.at(-1));
  const groups=[];
  for(const w of (ocr.words||[]).filter(w=>w.x>ocr.width*0.75&&w.y>ocr.height*0.18).sort((a,b)=>a.y-b.y)) {
    const cy=w.y+w.height/2;let group=groups.find(g=>Math.abs(g.y-cy)<ocr.height*0.008);
    if(!group){group={y:cy,words:[]};groups.push(group);}group.words.push(w);
  }
  const amount=s=>Number(s.replace(/W/i,''))*(/W/i.test(s)?10000:1);
  const range=s=>{const m=clean(s).replace(/[Il](?=W)/g,'1').match(/^(\d+(?:\.\d+)?W?)[-—–~～至·.](\d+(?:\.\d+)?W?)$/i);return m?[amount(m[1]),amount(m[2])].join('|'):null;};
  const actual=groups.sort((a,b)=>a.y-b.y).map(g=>range(g.words.sort((a,b)=>a.x-b.x).map(w=>w.text).join(''))).filter(Boolean);
  return expected.length && actual.length===expected.length && expected.every((s,i)=>range(s)===actual[i]) ? actual.length : 0;
}
export function assessTableImage(ocr, task, options) {
  const text = clean(ocr.text), reasons = [];
  if ((text.match(/公司(?:转让|资源表)/g) || []).length > 1 || (text.match(/序号/g) || []).length > 1) reasons.push("检测到多份表格或多个公司资源表标题，疑似拼图");
  if (/可随时变更|随时变更|资料齐全|可迁出/.test(text)) reasons.push("仍有底部优势说明");
  if(/示例|样例|演示/.test(text)) reasons.push("成品出现示例类禁用词");
  const title = clean(task.title).replace(/类/g, "");
  if (title && !text.replace(/类/g, "").includes(title)) reasons.push("标题与当前编号文案不符");
  const serial = new Set((ocr.words || []).filter((w) => w.x < ocr.width * 0.15 && w.y > ocr.height * 0.18).map((w) => clean(w.text).replace(/[O]/g, "0").replace(/[Il]/g, "1")).filter((t) => /^\d{1,2}$/.test(t)).map(Number).filter((n) => n >= 1 && n <= (options.tableMaxRows || 20)));
  const priceRows=serial.size < (options.tableMinRows || 18) ? matchedPriceRows(ocr,task) : 0;
  if (Math.max(serial.size,priceRows) < (options.tableMinRows || 18)) reasons.push("资源行核验不足：序号识别" + serial.size + "行，逐行价格匹配"+priceRows+"行");
  const lines=task.exactText.split(/\r?\n/).map(l=>l.replace(/^[|｜]|[|｜]$/g,'').split(/[|｜\t]/).map(clean));
  const header=lines.find(c=>c[0]==='序号');
  const industryIndex=header?header.indexOf('行业方向'):2;
  if(options.tableMinColumns && header) {
    const all=['序号','区域','行业方向','成立年限','纳税人类型','票据情况','银行情况','异常记录','区间'];
    if(header.some(h=>!text.includes(h)))reasons.push('成品缺少本次正文要求的表头');
    if(all.filter(h=>text.includes(h)).length>options.tableMaxColumns)reasons.push('成品列数超过附加提示词要求');
  }
  const industries = [...new Set(task.exactText.split(/\r?\n/).map((l) => l.replace(/^[|｜]|[|｜]$/g, "").split(/[|｜\t]/).map(clean)).filter((c) => c.length >= (options.tableMinColumns || 9) && c.length <= (options.tableMaxColumns || 9) && /^\d+$/.test(c[0])).map((c) => c[industryIndex]))];
  const score = industries.length ? industries.filter((s) => text.includes(s)).length / industries.length : 0;
  if (score < 0.55) reasons.push("行业数据与该图独立文案匹配不足：" + Math.round(score * 100) + "%");
  return { valid: !reasons.length, reasons, serialRows: serial.size, priceRows, industryMatch: score };
}
