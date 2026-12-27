.PHONY: setup run test

setup:
	uv venv --python 3.12 .venv
	uv pip install --python .venv/bin/python -r requirements.txt

run:
	.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8080 --timeout-graceful-shutdown 30

test:
	.venv/bin/python -m pytest -q
