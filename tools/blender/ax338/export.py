"""AX338-only source preparation; stock export products are read-only."""
import json
import struct
import bpy


def validate_export(path, clips):
    raw=path.read_bytes()
    length=struct.unpack_from('<I',raw,12)[0]
    doc=json.loads(raw[20:20+length])
    assert {a['name'] for a in doc['animations']}==set(clips)
    for animation in doc['animations']:
        duration=clips[animation['name']]['duration']
        for sampler in animation['samplers']:
            accessor=doc['accessors'][sampler['input']]
            assert abs(accessor['max'][0]-duration)<1e-7,(animation['name'],accessor['max'])
        for channel in animation['channels']:
            sampler=animation['samplers'][channel['sampler']]
            # One-key curves are always baked with our LINEAR fallback; one key cannot interpolate.
            if channel['target']['path']=='scale' and doc['accessors'][sampler['input']]['count']>1:
                assert sampler['interpolation']=='STEP',(animation['name'],channel)
            elif sampler['interpolation']=='STEP':
                accessor=doc['accessors'][sampler['output']]
                view=doc['bufferViews'][accessor['bufferView']]
                components=3 if accessor['type']=='VEC3' else 4
                offset=28+length+view.get('byteOffset',0)+accessor.get('byteOffset',0)
                values=struct.unpack_from('<'+'f'*(accessor['count']*components),raw,offset)
                assert all(values[i:i+components]==values[:components] for i in range(0,len(values),components)),(animation['name'],channel)
            else:
                assert sampler['interpolation']=='LINEAR',(animation['name'],channel)
    primitives=[p for n in doc['nodes'] if 'mesh' in n for p in doc['meshes'][n['mesh']]['primitives']]
    return {'triangles':sum(doc['accessors'][p['indices']]['count']//3 for p in primitives),'primitives':len(primitives),'materials':len(doc['materials']),'images':len(doc['images']),'bytes':len(raw)}
