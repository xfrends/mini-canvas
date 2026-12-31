/** Makes a .pptx the way PowerPoint writes one: slides that take most of their look from a layout, a master and a theme. */
import JSZip from 'jszip';
import { Resvg } from '@resvg/resvg-js';

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** 1 cm in EMU. A slide is 33.867 x 19.05 cm. */
export const cm = (v: number) => Math.round(v * 360_000);

export const xfrm = (x: number, y: number, w: number, h: number, more = '', tag = 'a:xfrm') => `<${tag} ${more}><a:off x="${cm(x)}" y="${cm(y)}"/><a:ext cx="${cm(w)}" cy="${cm(h)}"/></${tag}>`;
export const solid = (color: string, inner = '') => `<a:solidFill>${/^[0-9A-F]{6}$/.test(color) ? `<a:srgbClr val="${color}">${inner}</a:srgbClr>` : `<a:schemeClr val="${color}">${inner}</a:schemeClr>`}</a:solidFill>`;
export const run = (text: string, props = '', inner = '') => `<a:r><a:rPr lang="id-ID" ${props}>${inner}</a:rPr><a:t>${text}</a:t></a:r>`;
export const para = (content: string, props = '', inner = '') => `<a:p><a:pPr ${props}>${inner}</a:pPr>${content}</a:p>`;
let ids = 10;
/** A shape. `ph` makes it a placeholder; without `place` it stands where its layout has it. */
export function shape({ name = 'Shape', ph = '', place = '', geometry = '', look = '', body = '', bodyPr = '<a:bodyPr/>', style = '' }: { name?: string; ph?: string; place?: string; geometry?: string; look?: string; body?: string; bodyPr?: string; style?: string }): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${++ids}" name="${name}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph ${ph}/>` : ''}</p:nvPr></p:nvSpPr><p:spPr>${place}${geometry}${look}</p:spPr>${style}${body ? `<p:txBody>${bodyPr}<a:lstStyle/>${body}</p:txBody>` : ''}</p:sp>`;
}
export const preset = (name: string, adjust = '') => `<a:prstGeom prst="${name}"><a:avLst>${adjust}</a:avLst></a:prstGeom>`;

const THEME = `${HEAD}<a:theme ${NS} name="Test"><a:themeElements><a:clrScheme name="Test"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2A44"/></a:dk2><a:lt2><a:srgbClr val="F3F1EA"/></a:lt2><a:accent1><a:srgbClr val="2F6BFF"/></a:accent1><a:accent2><a:srgbClr val="FF7A45"/></a:accent2><a:accent3><a:srgbClr val="22A06B"/></a:accent3><a:accent4><a:srgbClr val="FFB020"/></a:accent4><a:accent5><a:srgbClr val="8E59FF"/></a:accent5><a:accent6><a:srgbClr val="00A3BF"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Test"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme><a:fmtScheme name="Test"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst/><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

const level = (n: number, indent: number, size: number) => `<a:lvl${n}pPr marL="${indent}" indent="-228600" algn="l"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="${size}">${solid('tx1')}<a:latin typeface="+mn-lt"/></a:defRPr></a:lvl${n}pPr>`;
const MASTER = `${HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
${shape({ name: 'Stripe', place: xfrm(0, 0, 0.6, 19.05), geometry: preset('rect'), look: solid('accent1') })}
${shape({ name: 'Title', ph: 'type="title"', place: xfrm(2.33, 1.01, 29.21, 3.68), geometry: preset('rect'), body: para(run('Click to edit')), bodyPr: '<a:bodyPr anchor="ctr"><a:normAutofit/></a:bodyPr>' })}
${shape({ name: 'Body', ph: 'type="body" idx="1"', place: xfrm(2.33, 5.07, 29.21, 12.09), geometry: preset('rect'), body: para(run('Click to edit')), bodyPr: '<a:bodyPr><a:normAutofit/></a:bodyPr>' })}
${shape({ name: 'Number', ph: 'type="sldNum" sz="quarter" idx="4"', place: xfrm(23.9, 17.66, 7.6, 1), geometry: preset('rect'), body: para(run('1')), bodyPr: '<a:bodyPr anchor="ctr"/>' }).replace('<a:lstStyle/>', `<a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="1200">${solid('tx1', '<a:tint val="75000"/>')}</a:defRPr></a:lvl1pPr></a:lstStyle>`)}
</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:buNone/><a:defRPr sz="4400">${solid('tx2')}<a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${level(1, 228600, 2800)}${level(2, 685800, 2400)}${level(3, 1143000, 2000)}</p:bodyStyle><p:otherStyle><a:defPPr/></p:otherStyle></p:txStyles></p:sldMaster>`;
const LAYOUT = `${HEAD}<p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content"><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shape({ ph: 'type="title"', body: para(run('Click')) })}${shape({ ph: 'idx="1"', body: para(run('Click')) })}${shape({ ph: 'type="sldNum" sz="quarter" idx="12"', body: para(run('1')) })}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

/** The number of the page, as the footer of a slide has it. */
export const pageNumber = () => shape({ ph: 'type="sldNum" sz="quarter" idx="12"', body: '<a:p><a:fld id="{1}" type="slidenum"><a:rPr/><a:t>99</a:t></a:fld></a:p>' });
export const png = (svg: string, width = 400) => new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng();

export interface SlideParts {
  /** The shapes of the slide. */
  tree: string;
  /** Before the shapes: <p:bg>. */
  bg?: string;
  /** After p:cSld: transition, timing. */
  after?: string;
  /** Attributes of p:sld. */
  attributes?: string;
  /** Files the slide points at, by relationship id. */
  files?: Record<string, { type: string; path: string; content: string | Uint8Array }>;
}

export async function pptx(slides: SlideParts[], size: [number, number] = [12_192_000, 6_858_000]): Promise<Uint8Array> {
  const zip = new JSZip();
  const rels = (part: string, list: [id: string, type: string, target: string][]) => {
    const [folder, file] = [part.slice(0, part.lastIndexOf('/')), part.slice(part.lastIndexOf('/') + 1)];
    zip.file(`${folder}/_rels/${file}.rels`, `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`);
  };
  zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);
  zip.file('ppt/presentation.xml', `${HEAD}<p:presentation ${NS}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${size[0]}" cy="${size[1]}"/><p:defaultTextStyle><a:defPPr/><a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1800">${solid('tx1')}<a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>`);
  rels('ppt/presentation.xml', [['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ...slides.map((_, i) => [`rId${i + 10}`, 'slide', `slides/slide${i + 1}.xml`] as [string, string, string])]);
  zip.file('ppt/theme/theme1.xml', THEME);
  zip.file('ppt/slideMasters/slideMaster1.xml', MASTER);
  rels('ppt/slideMasters/slideMaster1.xml', [['rId1', 'theme', '../theme/theme1.xml']]);
  zip.file('ppt/slideLayouts/slideLayout1.xml', LAYOUT);
  rels('ppt/slideLayouts/slideLayout1.xml', [['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]);
  slides.forEach(({ tree, bg = '', after = '', attributes = '', files = {} }, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`, `${HEAD}<p:sld ${NS} ${attributes}><p:cSld>${bg}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${after}</p:sld>`);
    rels(`ppt/slides/slide${i + 1}.xml`, [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...Object.entries(files).map(([id, f]) => [id, f.type, `../${f.path}`] as [string, string, string])]);
    for (const f of Object.values(files)) zip.file(`ppt/${f.path}`, f.content);
  });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

const cat = (values: string[], kind: 'str' | 'num') => `<c:${kind}Ref><c:f>x</c:f><c:${kind}Cache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:${kind}Cache></c:${kind}Ref>`;
export const chartXml = (kind: string, inner: string, series: { name: string; labels: string[]; values: number[] }[]) =>
  `${HEAD}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${NS}><c:chart><c:plotArea><c:layout/><c:${kind}>${inner}${series.map((s, i) => `<c:ser><c:idx val="${i}"/><c:tx>${cat([s.name], 'str')}</c:tx><c:cat>${cat(s.labels, 'str')}</c:cat><c:val>${cat(s.values.map(String), 'num')}</c:val></c:ser>`).join('')}</c:${kind}></c:plotArea></c:chart></c:chartSpace>`;
/** A frame that holds a table or a chart. */
export const frame = (place: [number, number, number, number], content: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${++ids}" name="Frame"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(...place, '', 'p:xfrm')}<a:graphic><a:graphicData>${content}</a:graphicData></a:graphic></p:graphicFrame>`;
