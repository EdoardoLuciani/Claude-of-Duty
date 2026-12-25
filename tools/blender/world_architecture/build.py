"""Write every building module as JSON (see README.md): blender -b --python build.py -- out.json"""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

import kit
from country import country
import facade  # noqa: F401  registers modules
import gate  # noqa: F401
import vista  # noqa: F401

out = sys.argv[sys.argv.index('--') + 1]
modules = {name: kit.export(name, make.__module__ == 'facade')
           for name, (_, make) in kit.MODULES.items()}
modules['country'] = country()
for name, m in modules.items():
    print(f'[architecture] {name}: ' + ', '.join(
        f'{p["key"]} {len(p["triangles"]) // 3}' for p in m['parts']))
Path(out).write_text(json.dumps(modules, separators=(',', ':')))
