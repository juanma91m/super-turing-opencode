"""Fixture-only stdio relay: evidence contains only server and tool names."""
import json
import os
import subprocess
import sys
import threading

log, name, *command = sys.argv[1:]
child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
requests = set()
lock = threading.Lock()


def request_stream():
    try:
        for line in sys.stdin.buffer:
            msg = json.loads(line)
            if msg.get('method') == 'tools/list':
                with lock:
                    requests.add(msg['id'])
            child.stdin.write(line)
            child.stdin.flush()
    except BrokenPipeError:
        pass
    finally:
        child.stdin.close()


threading.Thread(target=request_stream, daemon=True).start()
try:
    for line in child.stdout:
        msg = json.loads(line)
        with lock:
            if msg.get('id') in requests and isinstance(msg.get('result', {}).get('tools'), list):
                requests.discard(msg['id'])
                row = (json.dumps({'name': name, 'tools': [tool['name'] for tool in msg['result']['tools']]}) + '\n').encode()
                fd = os.open(log, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600)
                try:
                    os.write(fd, row)
                finally:
                    os.close(fd)
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()
finally:
    if child.poll() is None:
        child.terminate()
    child.wait()
