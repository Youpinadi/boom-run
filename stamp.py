# Run before publishing: puts a hash of each script and style in its address (index.html), so that a browser can never
# mix files kept from an older version with a newer page. The import map does it for the modules' own imports.
import glob, hashlib, json, re

page = open('index.html', encoding='utf-8').read()
tag = lambda f: f"{f}?v={hashlib.sha256(open(f, 'rb').read()).hexdigest()[:10]}"
page = re.sub(r'((?:src|href)=")((?:src/[\w/-]+\.js)|style\.css)(?:\?v=\w+)?"', lambda m: f'{m[1]}{tag(m[2])}"', page)
imports = {f'./{f}': f'./{tag(f)}' for f in sorted(glob.glob('src/game/*.js'))}
block = f'<script type="importmap">{json.dumps({"imports": imports}, separators=(",", ":"))}</script>'
if 'type="importmap"' in page:
    page = re.sub(r'<script type="importmap">.*?</script>', lambda m: block, page, flags=re.S)
else:
    page = page.replace('  <link rel="modulepreload"', f'  {block}\n  <link rel="modulepreload"', 1)
open('index.html', 'w', encoding='utf-8').write(page)
print(f'{len(imports)} modules stamped')
