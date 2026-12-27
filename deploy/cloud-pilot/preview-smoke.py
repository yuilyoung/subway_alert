"""Serve both layouts on loopback using their configured HTTP headers."""
import argparse
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import threading

from playwright.sync_api import sync_playwright

from pack_demo import package


@contextmanager
def serve(html, headers):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != '/':
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            for key, value in headers.items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(html)

        def log_message(self, *_):
            return
    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}/'
        finally:
            server.shutdown()
            thread.join()


def visit(browser, url, embed_url, output, mode):
    context = browser.new_context(viewport={'width': 390, 'height': 844}, reduced_motion='reduce', service_workers='block')
    requests, errors = [], []
    def guard(route):
        if route.request.url in (url, embed_url):
            route.continue_()
        else:
            requests.append(route.request.url.split(':',1)[0])
            route.abort()
    context.route('**/*', guard)
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    main = page.goto(url, wait_until='domcontentloaded')
    assert main and main.ok
    assert "frame-ancestors 'none'" in main.headers['content-security-policy']
    assert "connect-src 'none'" in main.headers['content-security-policy']
    page.get_by_role('combobox', name='모의 응답').select_option('limited')
    page.get_by_role('button', name='보기').click()
    page.get_by_text('요청 한도에 도달했습니다.', exact=False).first.wait_for()
    page.screenshot(path=str(output / f'{mode}-429.png'))
    page.get_by_role('combobox', name='모의 응답').select_option('live')
    page.get_by_role('button', name='보기').click()
    board = page.get_by_test_id('line-board')
    board.get_by_role('textbox', name='노선도 역명, 역번호 또는 열차번호 검색').fill('201')
    board.get_by_role('button', name='시청 · 201 ·', exact=False).click()
    board.get_by_role('heading', name='시청역 안내').wait_for()
    board.get_by_text('지하 2층 환승 통로', exact=True).wait_for()
    board.get_by_text('개찰구 방향과 전체 출구 위치는 미확인입니다.', exact=True).wait_for()
    board.get_by_text('시청역 빠른 환승', exact=True).wait_for()
    page.screenshot(path=str(output / f'{mode}-city-hall.png'))
    board.get_by_role('button', name='요금 안내', exact=True).click()
    board.get_by_role('button', name='같은 역 재승차', exact=True).wait_for()
    board.get_by_role('button', name='버스 환승', exact=True).wait_for()
    assert page.evaluate('localStorage.length + sessionStorage.length') == 0
    ok = page.evaluate("""async () => {
        const s=document.createElement('script');
        s.textContent='window.extraInlineRan=true';document.body.append(s);
        const blocked=await fetch('https://offline-policy.invalid/').then(()=>false,()=>true);
        return [blocked,window.extraInlineRan===undefined];
    }""")
    assert ok == [True, True]
    child = context.new_page()
    child.goto(embed_url)
    assert all(f.url != url for f in child.frames[1:])
    assert not requests and not errors
    context.close()
    print(f'PASS {mode} local HTTP, 429, City Hall facilities and fares, iframe/script blocked, external requests/storage 0')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('demo', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    demo, output = args.demo, args.output
    output.mkdir(parents=True, exist_ok=False)
    payload = output / 'layouts'
    package(demo, payload)
    altered = output / 'tampered.html'
    altered.write_bytes(demo.read_bytes() + b'\n')
    try:
        package(altered, output / 'unusable')
        raise AssertionError('Altered HTML passed')
    except ValueError:
        print('PASS rendered artifact SHA tampering rejected')
    finally:
        altered.unlink()
    vercel = json.loads((payload / 'vercel/vercel.json').read_text())
    assert vercel['git']['deploymentEnabled'] is False
    assert vercel['headers'][0]['source'] == '/(.*)'
    vheaders = {row['key']: row['value'] for row in vercel['headers'][0]['headers']}
    pheaders = dict(line.strip().split(': ', 1) for line in (payload / 'cloudflare-pages/_headers').read_text().splitlines()[1:])
    assert vheaders == pheaders
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(executable_path=os.environ.get('CHROMIUM', '/usr/bin/chromium'),
            args=['--no-sandbox', '--disable-background-networking', '--no-first-run'])
        for folder, headers in [('vercel/public', vheaders), ('cloudflare-pages', pheaders)]:
            with serve((payload / folder / 'index.html').read_bytes(), headers) as url:
                with serve(f'<iframe src="{url}"></iframe>'.encode(), {}) as embed_url:
                    visit(browser, url, embed_url, output, str(folder).split('/')[0])
        browser.close()


if __name__ == '__main__':
    main()
