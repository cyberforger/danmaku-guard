from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import socket
import webbrowser
from pathlib import Path

import uvicorn
from mitmproxy import options
from mitmproxy.tools.dump import DumpMaster

from guard.proxy import GuardAddon
from guard.service import GuardService
from guard.web import create_app


def check_ports(ports: list[int]) -> None:
    if len(set(ports)) != len(ports):
        raise ValueError("代理与控制页需要使用不同端口。")
    for port in ports:
        with socket.socket() as listener:
            try:
                listener.bind(("127.0.0.1", port))
            except OSError as error:
                raise ValueError(f"本地端口 {port} 已被占用，请检查工具是否已经启动。") from error


async def run(data_dir: Path, proxy_port: int, web_port: int, open_browser: bool):
    check_ports([proxy_port, web_port])
    service = GuardService(data_dir)
    master = DumpMaster(
        options.Options(listen_host="127.0.0.1", listen_port=proxy_port),
        with_termlog=False,
        with_dumper=False,
    )
    master.options.update(
        confdir=str(data_dir / "certificates"),
        allow_hosts=[r"^api\.dandanplay\.net(?::443)?$"],
        connection_strategy="lazy",
        upstream_cert=False,
    )
    master.addons.add(GuardAddon(service))
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(service, proxy_port, web_port),
            host="127.0.0.1",
            port=web_port,
            log_level="warning",
            access_log=False,
        )
    )
    tasks = [
        asyncio.create_task(master.run()),
        asyncio.create_task(server.serve()),
        asyncio.create_task(service.run_worker()),
        asyncio.create_task(service.shutdown.wait()),
        asyncio.create_task(service.run_maintenance()),
    ]
    print(f"Danmaku Guard Control Page: http://127.0.0.1:{web_port}", flush=True)
    print(f"Kazumi / Dandanplay Proxy : http://127.0.0.1:{proxy_port}", flush=True)
    print("Keep this window running while watching. Press Ctrl+C to stop.", flush=True)
    try:
        if open_browser:

            async def launch_browser():
                for _ in range(50):
                    if server.started:
                        webbrowser.open(f"http://127.0.0.1:{web_port}")
                        return
                    await asyncio.sleep(0.1)

            tasks.append(asyncio.create_task(launch_browser()))
        done, _ = await asyncio.wait(tasks[:5], return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        server.should_exit = True
        master.shutdown()
        tasks[2].cancel()
        tasks[3].cancel()
        tasks[4].cancel()
        await asyncio.gather(*tasks[:5], return_exceptions=True)
        for task in tasks[5:]:
            task.cancel()
        await service.classifier.aclose()
        service.store.close()


def main():
    parser = argparse.ArgumentParser(description="Danmaku Guard — AI anti-spoiler danmaku filter")
    parser.add_argument(
        "--data-dir", type=Path, default=Path(__file__).resolve().parents[1] / "data"
    )
    parser.add_argument("--proxy-port", type=int, default=17860)
    parser.add_argument("--web-port", type=int, default=17861)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.WARNING)
    try:
        asyncio.run(
            run(args.data_dir.resolve(), args.proxy_port, args.web_port, not args.no_browser)
        )
    except KeyboardInterrupt:
        pass
    except (ValueError, OSError) as error:
        raise SystemExit(str(error)) from error


if __name__ == "__main__":
    with contextlib.suppress(KeyboardInterrupt):
        main()
