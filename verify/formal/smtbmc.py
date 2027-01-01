# smtbmc as shipped with Yosys, run with a deeper Python stack (the chip nests very deeply)
import sys, threading, runpy, os
import yowasp_yosys
d = os.path.join(os.path.dirname(yowasp_yosys.__file__), 'share', 'python3')
sys.path.insert(0, d)
sys.setrecursionlimit(1000000); threading.stack_size(200 * 1024 * 1024)
import signal; signal.signal = lambda *a: None     # handlers need the main thread
code = [0]
def main():
    try:
        sys.argv[0] = 'yosys-smtbmc'
        runpy.run_path(os.path.join(os.path.dirname(yowasp_yosys.__file__), 'smtbmc.py'), run_name='__main__')
    except SystemExit as e:
        code[0] = e.code or 0
t = threading.Thread(target=main); t.start(); t.join(); sys.stdout.flush(); os._exit(code[0] if isinstance(code[0], int) else 1)
