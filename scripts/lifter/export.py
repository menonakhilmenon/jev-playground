"""Export a lifter checkpoint to ONNX (and check onnxruntime matches PyTorch).

  out/lifter/venv/bin/python -I scripts/lifter/export.py out/lifter/runs/e1 [best.pt|model.pt] [out.onnx]
"""
import json
import os
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import TCN  # noqa: E402
from train import export  # noqa: E402

run = sys.argv[1]
ck = sys.argv[2] if len(sys.argv) > 2 else 'best.pt'
cfg = json.load(open(f'{run}/cfg.json'))
net = TCN(C=cfg['C'], blocks=cfg['blocks'], drop=cfg['drop'])
net.load_state_dict(torch.load(f'{run}/{ck}', map_location='cpu'))
export(net, run, 'cpu', flip=os.environ.get('LIFTER_FLIP') == '1')
if len(sys.argv) > 3:
    os.replace(f'{run}/lifter.onnx', sys.argv[3])
print('exported', sys.argv[3] if len(sys.argv) > 3 else f'{run}/lifter.onnx')
