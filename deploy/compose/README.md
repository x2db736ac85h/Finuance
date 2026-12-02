# Docker Compose files

| File | For |
|---|---|
| `compose.prod.yaml` | **Installing a release.** The released images, Caddy for HTTPS (profile `caddy`), nothing built here. It needs only itself and `.env.prod.example` saved as `.env`; both are attached to every [release](https://github.com/x2db736ac85h/Finuance/releases). Guide: [docs/install-docker.md](../../docs/install-docker.md); reference: [docs/deploying.md](../../docs/deploying.md). |
| `.env.prod.example` | The settings template for `compose.prod.yaml` (`finuance.env.example` in a release) |
| `compose.yaml` | Development: builds the images from this repository (`make up`), every port on `127.0.0.1`, settings from the repository's `.env.example` |
| `compose.ci.yaml` | The end-to-end tests' stack on top of `compose.yaml` (`make test-e2e`) |
| `compose.demo.yaml` | Demo mode on top of `compose.yaml` (`make test-e2e-demo`) |
| `compose.observability.yaml` | Grafana, Prometheus, Loki and Tempo next to the development stack (`make up-observability`) |
| `compose.lab.yaml` | The traffic simulator's lab (`make sim-up`; [docs/simulator.md](../../docs/simulator.md)) |
| `observability/` | Alloy's and Prometheus's settings for the files above |

`tools/compose-install-test.sh` (`make test-compose-install`, and in CI and the release) installs `compose.prod.yaml` the way the guide does and signs in over HTTPS.
