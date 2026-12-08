# OpenBox

Inventário de data center com o mapa 3D como tela principal. A ideia é dar ao
time uma experiência nova para ver e cadastrar racks e equipamentos, sem copiar
o NetBox, mas conseguindo importar o que já está cadastrado nele.

Este primeiro passo é só o **protótipo do mapa 3D**, com dados de exemplo.

## O que o protótipo faz

- Gera a sala inteira a partir dos dados: piso elevado, fileiras em corredor
  frio/quente, racks de 42/45/48U e cada equipamento na posição em U, com
  profundidade total ou meia profundidade, montado na frente ou na traseira.
  Nada é modelado à mão.
- Cinco camadas no mesmo cenário (teclas `1` a `5`): **Status**, **Térmico**,
  **Energia** (kW alocados sobre o orçamento do feed), **U livres** e **Cliente**.
- Clique num rack: a câmera vai até ele, a fileira da frente é cortada para
  liberar a visão, as portas abrem e a ficha mostra capacidade, elevação
  frente/traseira e os dados de cada equipamento.
- Busca por rack, equipamento, IP, número de série, patrimônio ou cliente (`/`).
- Link direto para um rack: `#rack-B04`.

## Como rodar

O front é estático (HTML + módulos ES + Three.js local, sem CDN e sem build).

```sh
cd frontend
python3 -m http.server 8080
# abra http://localhost:8080
```

Em produção, o Apache serve a pasta `frontend/`. Veja
[`deploy/apache/openbox.conf`](deploy/apache/openbox.conf).

## Dados

`frontend/data/netbox-sample.json` imita as respostas da API REST do NetBox
(`dcim/sites`, `dcim/locations`, `dcim/racks`, `dcim/devices`,
`dcim/device-types`, `dcim/power-feeds`, `tenancy/tenants`). Tudo é fictício e
gerado por `node tools/gen-sample.mjs`.

O NetBox não guarda fileira nem posição do rack no piso, então o protótipo usa
campos personalizados no rack: `fileira`, `posicao_fileira` e
`temp_entrada_c` (este último é uma leitura estática de exemplo; telemetria ao
vivo fica para depois).

`frontend/assets/js/model.js` converte esse formato no modelo interno. Quando
existir a API, só a origem dos dados muda.

## Arquitetura alvo

| Servidor | Papel |
| --- | --- |
| 1 · Debian 13 | Apache servindo o front e fazendo proxy de `/api` para a API em FastAPI |
| 2 · Debian 13 | PostgreSQL |

Ainda não há backend neste protótipo.

## Estrutura

```
frontend/
  index.html
  assets/css/app.css
  assets/js/model.js    adaptador NetBox -> modelo interno
  assets/js/layers.js   camadas e cores
  assets/js/scene.js    cena Three.js procedural
  assets/js/main.js     painéis, busca, ficha do rack
  assets/fonts/         IBM Plex (OFL)
  vendor/three/         Three.js r187 (MIT)
  data/netbox-sample.json
tools/gen-sample.mjs    gerador dos dados de exemplo
deploy/apache/          vhost de exemplo
```
