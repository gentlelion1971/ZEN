"""Optional loopback GUI grounding service. No mouse/keyboard access.
Requires an isolated Python environment with compatible torch/transformers/Pillow.
Only loads local model files on the first inference request.
"""
import argparse, base64, io, json, os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'

def main():
    p = argparse.ArgumentParser()
    p.add_argument('--model-dir', required=True)
    p.add_argument('--provider', choices=['showui', 'gui-owl', 'ui-tars'], required=True)
    p.add_argument('--port', type=int, default=8766)
    p.add_argument('--device',choices=['cpu','cuda','cuda-4bit','mps'],default='cpu')
    args = p.parse_args()
    model_dir = Path(args.model_dir).resolve(strict=True)
    if not model_dir.is_dir():
        raise ValueError('Model directory is required')
    model_id = model_dir.name
    runtime = None
    token = os.environ.get('OPENBUDDY_GUI_TOKEN','')
    device = args.device

    def infer(body):
        nonlocal runtime
        if body.get('model') != model_id:
            raise ValueError('Unknown local model')
        items = body['messages'][-1]['content']
        image_data = next(x['image_url']['url'] for x in items if x['type'] == 'image_url')
        if not image_data.startswith('data:image/png;base64,'):
            raise ValueError('Only inline PNG data is accepted')
        from PIL import Image
        image = Image.open(io.BytesIO(base64.b64decode(image_data.split(',', 1)[1], validate=True))).convert('RGB')
        if image.width * image.height > 10000000:
            raise ValueError('Image too large')
        prompt = next(x['text'] for x in items if x['type'] == 'text')
        import torch
        if runtime is None:
            from transformers import AutoProcessor, Qwen2VLForConditionalGeneration, Qwen2_5_VLForConditionalGeneration, Qwen3VLForConditionalGeneration
            from transformers import AutoConfig
            conf = AutoConfig.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False)
            classes = {'qwen2_vl': Qwen2VLForConditionalGeneration, 'qwen2_5_vl': Qwen2_5_VLForConditionalGeneration, 'qwen3_vl': Qwen3VLForConditionalGeneration}
            cls = classes.get(conf.model_type)
            if cls is None:
                raise ValueError('Unsupported local model architecture')
            processor = AutoProcessor.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False, min_pixels=256*28*28, max_pixels=1344*28*28)
            if device.startswith('cuda') and not torch.cuda.is_available(): raise RuntimeError('CUDA unavailable in installed torch runtime')
            if device == 'mps' and not torch.backends.mps.is_available(): raise RuntimeError('MPS unavailable')
            options = {}
            if device == 'cuda-4bit':
                from transformers import BitsAndBytesConfig
                options['quantization_config'] = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type='nf4', bnb_4bit_compute_dtype=torch.float16, bnb_4bit_use_double_quant=True)
            model = cls.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False, use_safetensors=True, device_map={'':'cuda:0' if device.startswith('cuda') else device}, torch_dtype=torch.float16 if device != 'cpu' else torch.float32, attn_implementation='sdpa', **options)
            model.eval()
            runtime = processor, model
        processor, model = runtime
        message = [{'role':'user','content':[{'type':'image','image':image},{'type':'text','text':prompt}]}]
        text = processor.apply_chat_template(message, tokenize=False, add_generation_prompt=True)
        inputs = processor(text=[text], images=[image], padding=True, return_tensors='pt').to(model.device)
        with torch.inference_mode():
            output = model.generate(**inputs, max_new_tokens=96, do_sample=False)
        return processor.batch_decode(output[:, inputs.input_ids.shape[1]:], skip_special_tokens=True, clean_up_tokenization_spaces=False)[0]

    class Handler(BaseHTTPRequestHandler):
        def send(self, status, body):
            data = json.dumps(body).encode('utf8')
            self.send_response(status); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(data))); self.end_headers(); self.wfile.write(data)
        def authorized(self):
            import hmac
            return not token or hmac.compare_digest(self.headers.get('Authorization',''), 'Bearer '+token)
        def do_GET(self):
            if not self.authorized(): self.send(403,{'error':'Forbidden'}); return
            if self.path == '/v1/models': self.send(200, {'data':[{'id':model_id}]})
            else: self.send(404, {'error':'Not found'})
        def do_POST(self):
            if not self.authorized(): self.send(403,{'error':'Forbidden'}); return
            if self.path != '/v1/chat/completions': self.send(404, {'error':'Not found'}); return
            try:
                n = int(self.headers.get('Content-Length','0'))
                if n <= 0 or n > 24*1024*1024: raise ValueError('Invalid request size')
                content = infer(json.loads(self.rfile.read(n)))
                self.send(200, {'choices':[{'message':{'content':content}}]})
            except Exception as e:
                self.send(500, {'error':str(e)})
    server=HTTPServer(('127.0.0.1', args.port), Handler)
    print(json.dumps({'port':server.server_port,'model':model_id}),flush=True)
    server.serve_forever()

if __name__ == '__main__': main()
