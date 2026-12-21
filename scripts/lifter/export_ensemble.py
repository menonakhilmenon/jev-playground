"""Export the mean of several lifter checkpoints (+ optional flip TTA) as one ONNX model.

  out/lifter/venv/bin/python -I scripts/lifter/export_ensemble.py out.onnx [--flip] [--fp16] run1/best.pt run2/best.pt ...
--fp16 stores the weights as float16 (computed in float32 after a Cast), halving the file size.
"""
import json
import os
import sys

import numpy as np
import torch
import torch.nn as nn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import TCN, Padded  # noqa: E402


class Mean(nn.Module):
    def __init__(self, models):
        super().__init__()
        self.models = nn.ModuleList(models)

    def forward(self, x):
        return torch.stack([m(x) for m in self.models]).mean(0)


def main():
    args = sys.argv[1:]
    out = args.pop(0)
    flip = '--flip' in args
    fp16 = '--fp16' in args
    cks = [a for a in args if not a.startswith('--')]
    models = []
    for ck in cks:
        cfg = json.load(open(os.path.join(os.path.dirname(ck), 'cfg.json')))
        net = TCN(C=cfg['C'], blocks=cfg['blocks'], drop=cfg['drop'])
        net.load_state_dict(torch.load(ck, map_location='cpu'))
        models.append(Padded(net.eval(), flip=flip).eval())
    m = Mean(models).eval()
    x = torch.randn(1, 200, 33, 3)
    torch.onnx.export(m, (x,), out, input_names=['x'], output_names=['y'], dynamic_axes={'x': {1: 'T'}, 'y': {1: 'T'}}, opset_version=17, dynamo=False)
    if fp16:
        import onnx
        from onnx import helper, numpy_helper, TensorProto
        g = onnx.load(out)
        new_inits, casts = [], []
        for init in g.graph.initializer:
            arr = numpy_helper.to_array(init)
            if arr.dtype == np.float32 and arr.size > 1024:
                h = numpy_helper.from_array(arr.astype(np.float16), init.name + '_fp16')
                new_inits.append(h)
                casts.append(helper.make_node('Cast', [init.name + '_fp16'], [init.name], to=TensorProto.FLOAT))
            else:
                new_inits.append(init)
        del g.graph.initializer[:]
        g.graph.initializer.extend(new_inits)
        nodes = list(g.graph.node)
        del g.graph.node[:]
        g.graph.node.extend(casts + nodes)
        onnx.save(g, out)
    import onnxruntime as ort
    s = ort.InferenceSession(out, providers=['CPUExecutionProvider'])
    for TT in (50, 300):
        xx = torch.randn(1, TT, 33, 3)
        y0 = m(xx).detach().numpy()
        y1 = s.run(None, {'x': xx.numpy()})[0]
        print(f'T={TT}: max |onnx - torch| = {np.abs(y0 - y1).max():.2e} m')
    print('exported', out, f'{os.path.getsize(out) / 1e6:.1f} MB', f'{len(cks)} models', 'flip' if flip else '', 'fp16 weights' if fp16 else '')


if __name__ == '__main__':
    main()
