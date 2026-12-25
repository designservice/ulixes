import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it, vi } from 'vitest';
import { parseUlyssesTheme } from '../src/themes/ulysses-theme';

async function themeArchive(
	name: string,
	xml: string,
	path = 'Theme.xml'
): Promise<Blob & { name: string }> {
	const writer = new BlobWriter('application/zip');
	const zip = new ZipWriter(writer, { useWebWorkers: false });
	await zip.add(path, new TextReader(xml));
	const blob = await zip.close();
	Object.defineProperty(blob, 'name', { value: name });
	return blob as Blob & { name: string };
}

const FREESTRACTION_XML = `
<theme version="6" displayName="Freestraction (copy)">
	<palette version="2" mode="light">
		<color identifier="foreground" value="656565ff"/>
		<color identifier="background" value="f3f3f3ff"/>
		<color value="009bc9ff"/>
		<color value="c23184ff"/>
		<color value="dbc831ff"/>
		<color value="fff9caff"/>
		<color value="0073a8ff"/>
		<color value="c43836ff"/>
		<color value="cc8038ff"/>
		<color value="9f8e43ff"/>
		<color value="009155ff"/>
		<color value="000000ff"/>
		<color value="ffffffff"/>
	</palette>
	<palette version="2" mode="dark">
		<color identifier="foreground" value="999999ff"/>
		<color identifier="background" value="1a1a1aff"/>
		<color value="a99400ff"/>
		<color value="c23184ff"/>
		<color value="dbc831ff"/>
	</palette>
	<item definition="heading1" colorsLight="0,0;0,0;" colorsDark="0,0;0,0;" traits="bold"/>
	<item definition="blockquote" colorsLight="0,0;0,-4;0,-5" colorsDark="0,0;0,-4;" traits="bold"/>
	<item definition="orderedList" colorsLight=";0,0;" colorsDark=";0,0;" traits="bold"/>
	<item definition="unorderedList" colorsLight=";0,0;" colorsDark=";0,0;" traits="bold"/>
	<item definition="emph" colorsLight="0,0;0,-4;" colorsDark="0,0;0,-4;" traits="bold,italic"/>
	<item definition="strong" colorsLight="1,0;1,-4;" colorsDark="1,0;1,-4;" traits="bold"/>
	<item definition="link" colorsLight="4097,8;4097,3;4097,2" colorsDark="4097,3;4097,2;4096,8" traits="bold"/>
	<item definition="image" colorsLight=";1,-4;1,-4" colorsDark=";1,-4;1,-4"/>
</theme>`;

const SIMPLE_XML = `
<theme version="6" displayName="Simple">
	<palette version="2" mode="light">
		<color identifier="foreground" value="3f3a34ff"/>
		<color identifier="background" value="f3f1edff"/>
		<color value="459dc9ff"/>
		<color value="457ec9ff"/>
		<color value="8c418aff"/>
		<color value="c44287ff"/>
	</palette>
	<palette version="2" mode="dark">
		<color identifier="foreground" value="f3f1edff"/>
		<color identifier="background" value="3f3a34ff"/>
		<color value="459dc9ff"/>
		<color value="457ec9ff"/>
		<color value="8c418aff"/>
		<color value="c44287ff"/>
	</palette>
	<item definition="heading1" colorsLight=";;" colorsDark=";;" traits="bold"/>
	<item definition="blockquote" colorsLight=";0,-4;" colorsDark=";0,-4;" traits="italic"/>
	<item definition="unorderedList" colorsLight=";;" colorsDark=";;"/>
	<item definition="emph" colorsLight=";4097,1;" colorsDark=";4097,1;" traits="italic"/>
	<item definition="strong" colorsLight=";4097,1;" colorsDark=";4097,1;" traits="bold"/>
	<item definition="link" colorsLight="0,0;0,0;0,-2" colorsDark="0,1;0,-2;0,-2"/>
	<item definition="image" colorsLight=";3,0;" colorsDark=";3,-1;"/>
</theme>`;

describe('Ulysses editor theme import', () => {
	it('parses the Freestraction palette, reserved colours, indices, and traits', async () => {
		const preset = await parseUlyssesTheme(await themeArchive(
			'Freestraction.ultheme',
			FREESTRACTION_XML,
			'Freestraction/Theme.xml'
		));

		expect(preset).toMatchObject({
			id: 'ulysses-freestraction-copy',
			displayName: 'Freestraction (copy)',
			sourceVersion: '6'
		});
		expect(preset.light.background).toBe('#f3f3f3');
		expect(preset.light.foreground).toBe('#656565');
		expect(preset.dark.background).toBe('#1a1a1a');
		expect(preset.dark.foreground).toBe('#999999');
		expect(preset.light.heading).toMatchObject({
			tag: '#009bc9',
			text: '#009bc9',
			traits: ['bold']
		});
		expect(preset.dark.heading.text).toBe('#a99400');
		expect(preset.light.list.text).toBe('#009bc9');
		expect(preset.light.list.traits).toEqual(['bold']);
		expect(preset.light.strong).toMatchObject({
			tag: '#c23184',
			text: '#c23184',
			traits: ['bold'],
			tones: { tag: 0, text: -4, highlight: null }
		});
		expect(preset.light.emphasis.traits).toEqual(['bold', 'italic']);
		expect(preset.light.link.text).toBe('#656565');
		expect(preset.light.image.text).toBe('#c23184');
		expect(preset.light.blockquote).toMatchObject({
			tag: '#009bc9',
			text: '#009bc9',
			highlight: '#009bc9',
			traits: ['bold'],
			tones: { tag: 0, text: -4, highlight: -5 }
		});
		expect(() => JSON.parse(JSON.stringify(preset))).not.toThrow();
	});

	it('parses Simple and falls back to the editor foreground for empty slots', async () => {
		const preset = await parseUlyssesTheme(
			await themeArchive('Simple.ultheme', SIMPLE_XML)
		);

		expect(preset.light.background).toBe('#f3f1ed');
		expect(preset.light.foreground).toBe('#3f3a34');
		expect(preset.dark.background).toBe('#3f3a34');
		expect(preset.dark.foreground).toBe('#f3f1ed');
		expect(preset.light.heading).toMatchObject({
			tag: null,
			text: '#3f3a34',
			traits: ['bold']
		});
		expect(preset.light.list.text).toBe('#3f3a34');
		expect(preset.light.emphasis).toMatchObject({
			text: '#3f3a34',
			traits: ['italic']
		});
		expect(preset.light.link).toMatchObject({
			tag: '#459dc9',
			text: '#459dc9',
			highlight: '#459dc9'
		});
		expect(preset.light.image.text).toBe('#c44287');
	});

	it('maps 4096/4097, preserves 0-based accent positions, and converts RGBA alpha', async () => {
		const xml = `
			<theme version="7" displayName="Alpha">
				<palette mode="light">
					<color identifier="foreground" value="102030ff"/>
					<color identifier="background" value="f0e0d080"/>
					<color value="33669980"/>
					<color value="abcdef40"/>
				</palette>
				<item definition="divider" colorsLight="4096,2;4097,-1;1,0" traits="underline,underline"/>
			</theme>`;
		const preset = await parseUlyssesTheme(await themeArchive('Alpha.ultheme', xml));

		expect(preset.light.background).toBe('rgba(240, 224, 208, 0.502)');
		expect(preset.light.foreground).toBe('#102030');
		expect(preset.light.divider).toMatchObject({
			tag: 'rgba(240, 224, 208, 0.502)',
			text: '#102030',
			highlight: 'rgba(171, 205, 239, 0.251)',
			traits: ['underline'],
			tones: { tag: 2, text: -1, highlight: 0 }
		});
		expect(preset.dark.background).toBe('#1e1e1e');
		expect(preset.dark.foreground).toBe('#dddddd');
	});

	it('rejects mismatched XML tags before reading the palette', async () => {
		const broken = SIMPLE_XML.replace('</theme>', '</wrong>');
		await expect(parseUlyssesTheme(await themeArchive('Broken.ultheme', broken)))
			.rejects.toThrow('The theme contains invalid Theme.xml markup.');
	});

	it('rejects ZIP files without Theme.xml', async () => {
		await expect(parseUlyssesTheme(await themeArchive(
			'Not a theme.ultheme',
			'<ignored/>',
			'Info.xml'
		))).rejects.toThrow('Theme.xml was not found');
	});
});

it('applies independent list styles and all heading levels and clears both palettes on a theme change', async () => {
  const {default: Plugin} = await import('../src/main');
  const names = ['heading1','heading2','heading3','heading4','heading5','heading6','orderedList','unorderedList',
    'blockquote','emph','strong','link','mark','delete','divider','footnote','inlineComment','codeblock','table'];
  const items = names.map((name,i)=>'<item definition="'+name+'" colorsLight=";'+(i%2)+',0;" colorsDark=";'
    +(1-i%2)+',0;" traits="'+(i%2?'italic':'bold')+'"/>').join('');
  const xml = FREESTRACTION_XML.slice(0,FREESTRACTION_XML.indexOf('<item'))+items+'</theme>';
  const preset = await parseUlyssesTheme(await themeArchive('Sample.ultheme',xml));
  const vars = new Map<string,string>();
  const plugin = new Plugin({} as never) as any;
  const flags = new Set<string>();
  vi.stubGlobal('document',{body:{classList:{add:flags.add.bind(flags),remove:flags.delete.bind(flags)},
    style:{setProperty:vars.set.bind(vars),removeProperty:vars.delete.bind(vars)}}});
  try {
    for (const prefix of ['light','dark'] as const) {
      plugin.applyImportedThemeMode(document.body,prefix,preset[prefix]);
      const keys = ['h1','h2','h3','h4','h5','h6','ordered-list','list','blockquote','emphasis','strong','link','highlight','redact','divider','footnote','comment','codeBlock','table'];
      const colors = prefix === 'light' ? ['#009bc9','#c23184'] : ['#c23184','#a99400'];
      keys.forEach((key,i)=>{
        const property = '--ms-import-'+prefix+'-'+key;
        expect(vars.get(property)).toBe(colors[i%2]);
        expect(vars.get(property+'-weight')).toBe(i%2?'inherit':'700');
        expect(vars.get(property+'-style')).toBe(i%2?'italic':'normal');
      });
    }
    expect(flags.size).toBe(14);
    plugin.clearImportedThemeVariables(document.body);
    expect(vars.size).toBe(0);
    expect(flags.size).toBe(0);
    plugin.applyImportedThemeMode(document.body,'light',{...preset.light,table:undefined,highlight:{text:'url(other)',traits:[]}});
    expect(flags.has('ms-import-light-table')).toBe(false);
    expect(flags.has('ms-import-light-highlight')).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it('accepts a file from the Settings window and refuses a theme with no valid palette',async()=>{
  const file=await themeArchive('Sample.ultheme',SIMPLE_XML);
  expect((await parseUlyssesTheme({size:file.size,arrayBuffer:()=>file.arrayBuffer()} as Blob)).light)
    .toEqual((await parseUlyssesTheme(file)).light);
  await expect(parseUlyssesTheme(await themeArchive('Empty.ultheme','<theme version="6"><palette mode="light"/></theme>')))
    .rejects.toThrow('no usable colors');
});
