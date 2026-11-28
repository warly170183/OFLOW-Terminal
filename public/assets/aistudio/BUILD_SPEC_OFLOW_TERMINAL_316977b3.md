# BUILD SPEC — OFLOW Terminal (fase 1: Footprint + TPO + DOM)

Fecha: 27/11/2026 · Destino: VS Code con Claude · Referencia visual: vídeo de 45 s de un terminal de orderflow (código, nombre y diseño propios).

## 0. Prompt de arranque

```text
Lee BUILD_SPEC_OFLOW_TERMINAL.md completo. En reference/ está el prototipo (JavaScript) con sus pruebas.
Construye la fase que te indique, y solo esa. Antes de programar, enumera los archivos que vas a tocar.
Porta la lógica de reference/src/core.js y feeds.js a TypeScript sin cambiar su comportamiento,
y porta primero sus pruebas. No des una fase por terminada sin cumplir sus criterios de aceptación.
Si un endpoint no responde como dice el documento, consulta la documentación oficial y avísame.
```

## 1. Objetivo y alcance

Terminal web de análisis, sin cuenta ni claves, con datos públicos de perpetuos USDT de OKX, Binance y Bybit, y del perpetuo de Hyperliquid.

| Elemento visto en el vídeo | Prototipo | Fase |
|---|---|---|
| Footprint 1m/5m/15m con niveles clave | Hecho | F2 |
| TPO diario, unir/separar perfiles | Hecho (unir, separar, letras) | F3 |
| DOM con Vol, Bids, Precio, Asks, Venta, Compra | Hecho | F4 |
| Dibujo | Solo líneas horizontales | F5 |
| Pestañas, layouts, alertas, más tipos de gráfico | No | F5 |
| Historial grabado | No | F6 |
| Mapas de liquidación y liquidez | No | Posterior |
| Agente IA | No | Posterior |
| Posicionamiento, mercados, Fed, heatmap cripto | No | Posterior |

**Fuera de alcance:** envío de órdenes, claves de exchange, botón «Trade», señales de entrada.

## 2. Reglas del proyecto (copiar a `CLAUDE.md`)

1. Solo endpoints públicos. Ninguna clave en el código ni en el navegador.
2. La app no opera.
3. Todo dato aproximado se marca con `≈`; todo modelo, como «estimado».
4. Nunca presentar como completo un dato incompleto: ver cobertura (§6.6).
5. Un exchange caído no detiene a los demás, y la interfaz dice cuál falta.
6. Cálculos en funciones puras, con pruebas. La interfaz no calcula.
7. Tiempo interno en milisegundos UTC. Volumen interno en moneda base.

## 3. Stack y estructura

TypeScript estricto, Vite, React (solo barras, menús y layout), Canvas 2D para los tres paneles, Web Worker para conexiones y agregación, Vitest y Playwright.

```text
oflow/
├─ src/
│  ├─ core/        # footprint, tpo, levels, book, coverage (puro)
│  ├─ feeds/       # base.ts, okx.ts, binance.ts, bybit.ts, hyperliquid.ts
│  ├─ worker/      # ingesta, almacén, instantáneas hacia la UI
│  ├─ panels/      # footprint/, tpo/, dom/
│  ├─ ui/          # barra, estado, menús, pestañas móviles
│  └─ settings/    # persistencia en localStorage (con try/catch)
├─ test/           # unitarias, fixtures por exchange, reconciliación en vivo
└─ reference/      # prototipo
```

El worker envía a la UI solo las filas visibles, como máximo 10 veces por segundo.

## 4. Modelo de datos

```ts
type ExId = 'okx' | 'binance' | 'bybit' | 'hyper';
interface Trade  { ex: ExId; t: number; price: number; qty: number; buy: boolean } // buy = agresor comprador
interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
interface BookState { bids: Map<number, number>; asks: Map<number, number>; ready: boolean }
interface Coverage  { from?: number; gaps: [number, number][]; downSince?: number }
// minuto -> exchange -> índice de precio base -> [ventaAgresiva, compraAgresiva]
type TradeStore = Map<number, Partial<Record<ExId, Map<number, [number, number]>>>>;
```

Paso base de precio: paso 1-2-5 más cercano por arriba a `precio × 0,00001`. Retención en memoria: 720 minutos.

## 5. Fuentes de datos

### 5.1 Estado de verificación (27/11/2026)

| Exchange | Comprobado |
|---|---|
| OKX | WebSocket y REST en vivo; footprint cuadrado con velas oficiales |
| Hyperliquid | WebSocket y REST en vivo; un minuto completo revisado contra su vela |
| Bybit | WebSocket en vivo en navegador; formato del libro revisado en documentación. **REST sin probar** (403 desde el entorno de pruebas) |
| Binance | **Sin probar en vivo** (451 desde el entorno de pruebas). URLs y sincronización del libro revisadas en documentación; REST y campos de `aggTrade` por confirmar |

Los límites de peticiones citados abajo hay que confirmarlos antes de endurecer el cliente.

### 5.2 Conexiones

| | OKX | Binance USDⓈ-M | Bybit linear | Hyperliquid |
|---|---|---|---|---|
| Símbolo | `BTC-USDT-SWAP` | `BTCUSDT` | `BTCUSDT` | `BTC` |
| WebSocket | `wss://ws.okx.com:8443/ws/v5/public` (alternativa: 443) | `wss://fstream.binance.com/market/stream` y `/public/stream` | `wss://stream.bybit.com/v5/public/linear` | `wss://api.hyperliquid.xyz/ws` |
| Operaciones | `trades` | `@aggTrade` (ruta `/market`) | `publicTrade.{s}` | `trades` |
| Libro | `books` (400 niveles) | `@depth@100ms` (ruta `/public`) + REST | `orderbook.200.{s}` | `l2Book` (20 niveles) |
| Latido | texto `ping` | lo gestiona el navegador | `{"op":"ping"}` | `{"method":"ping"}` |
| Lado agresor | `side` | `m=true` → vende | `S` | `B` compra, `A` venta |
| Unidad | contratos × `ctVal × ctMult` | moneda | moneda | moneda |

Binance retiró las rutas antiguas de futuros el 23/04/2026: sin `/market` o `/public`, la conexión puede abrirse y no entregar datos.

### 5.3 Sincronización del libro

- **OKX:** `snapshot` y luego `update`. Exigir `prevSeqId == último seqId`; si no, reconectar. El `checksum` está obsoleto.
- **Binance:** acumular eventos, pedir `GET /fapi/v1/depth?limit=1000`, descartar `u < lastUpdateId`, el primero debe cumplir `U ≤ lastUpdateId ≤ u`, y después `pu == u` anterior. Cantidad 0 borra el nivel. No contar operaciones hasta tener libro.
- **Bybit:** `snapshot` reinicia (también si `u == 1`); en `delta`, tamaño 0 borra.
- **Hyperliquid:** cada mensaje sustituye el libro entero.

### 5.4 Reconexión

Espera exponencial de 1 a 30 s, límite de 8 s para conectar, reconexión tras 35 s de silencio. Al caer, se marca el hueco desde la última operación recibida. En Hyperliquid se descartan las operaciones anteriores a la suscripción.

### 5.5 Velas e histórico

| | Velas | Histórico de operaciones |
|---|---|---|
| OKX | `/api/v5/market/candles` y `history-candles`; usar volumen `volCcy` | `/market/history-trades?type=1&after={tradeId}` (100 por petición) |
| Binance | `/fapi/v1/klines` | `/fapi/v1/aggTrades?fromId=` (hasta 1000) |
| Bybit | `/v5/market/kline` (orden inverso) | no se usa |
| Hyperliquid | `POST /info` `candleSnapshot` | no se usa |

Empalme sin duplicados: en OKX, el histórico empieza antes de `tradeId − count + 1` de la primera operación en vivo; en Binance, antes del primer id `a`.

## 6. Cálculos

### 6.1 Footprint
Celda = suma de venta y compra agresivas por fila de precio, vela y exchange activo. Delta = compra − venta. POC = fila de más volumen. Modos: venta × compra, delta, volumen. Celda automática: paso 1-2-5 que deje filas de unos 14 px, nunca menor que el paso base.

### 6.2 Desequilibrio diagonal
Compra en fila `r` si `compra[r] ≥ 3 × venta[r−1]`; venta si `venta[r] ≥ 3 × compra[r+1]`. Volumen mínimo: la mediana de las celdas de la vela. La fila vecina debe existir.

### 6.3 TPO
Velas de 30 min de la referencia, un perfil por día UTC, letras A–Z y a–v. Cada vela marca todas las filas entre mínimo y máximo. POC: fila con más letras (empate: la más central). Área de valor 70 %: desde el POC se añade la fila contigua con más letras (empate: la superior). Balance inicial: periodos A y B. Single prints: filas interiores con una sola letra, excluidas las dos extremas de cada lado. Unir perfiles conserva las letras de cada día. Fila automática: 1-2-5 sobre `precio × 0,0008`.

### 6.4 Niveles clave
| Nivel | Cálculo | Precisión |
|---|---|---|
| pdHigh / pdLow | velas 30m del día UTC anterior | exacto para la referencia |
| dVWAP≈ | `Σ((h+l+c)/3 × v) / Σv`, velas 5m del día | aproximado |
| pwVWAP≈ | igual, velas 1h de la semana anterior (lunes UTC) | aproximado |
| dPOC≈ | volumen de cada vela 5m repartido entre mínimo y máximo | aproximado |

En F6 pasan a calcularse con operaciones reales.

### 6.5 DOM agregado
Bids agrupados hacia abajo y asks hacia arriba según el paso. **Alineación:** `desfase = mid_referencia − mid_exchange`. En el libro se aplica el desfase instantáneo (el suavizado cruza el libro sumado); en operaciones, una media exponencial (factor 0,1 cada 500 ms). Se puede desactivar. Columnas Venta/Compra: ventana elegible. Vol: todo lo retenido.

### 6.6 Cobertura
Una vela está completa para un exchange si su cobertura empieza antes de la apertura, no hay hueco que la solape y no está caído durante ella. «Parcial n/m» indica cuántos exchanges la cubren. Los que nunca entregaron datos se anuncian como ausentes. El CVD suma solo velas visibles completas.

## 7. Interfaz

- Tres columnas en escritorio; por debajo de 980 px, pestañas Footprint / TPO / DOM.
- Barra: moneda, referencia, unidades, histórico, alineación. Pie: estado y retraso por exchange, con interruptor.
- Footprint: arrastrar desplaza, rueda cambia ancho de vela, rueda sobre el eje cambia escala, doble clic pone o quita línea.
- TPO: arrastrar, rueda, clic en perfil abre menú.
- DOM: rueda o arrastre desplaza, doble clic centra.
- Tema oscuro; compra verde, venta roja, área de valor azul. Distinguir también por posición y signo, no solo por color.

## 8. Fases y criterios de aceptación

| Fase | Entrega | Se acepta cuando |
|---|---|---|
| F0 | Proyecto, tipos, `core/` portado | Las pruebas del prototipo pasan en Vitest |
| F1 | Worker y cuatro adaptadores | Cada uno reconecta tras cortar la red; fixtures verdes; 30 min sin huecos no anunciados |
| F2 | Footprint | En 10 minutos completos, volumen frente a vela oficial con diferencia < 0,1 % en cada exchange probado por separado; investigar cualquier desvío |
| F3 | TPO | POC, VAH, VAL e IB coinciden con un cálculo manual de un día |
| F4 | DOM | Libro de un solo exchange nunca cruzado; mejor bid/ask coincide con su web |
| F5 | Layouts, pestañas, dibujo (tendencia, rectángulo, texto), alertas, velas/Heikin Ashi/perfil de volumen | La configuración sobrevive a recargar |
| F6 | Servicio Node que graba operaciones y libro (SQLite o Parquet) | Al abrir se cargan 24 h sin huecos no anunciados |

Rendimiento: dibujo < 16 ms con 4 exchanges, memoria estable tras 4 horas.

## 9. Pruebas

1. Unitarias de agregación, cobertura, desequilibrios, área de valor, TPO, niveles y libro.
2. Adaptadores con mensajes grabados: lado, unidades, secuencia, snapshot desfasado.
3. Reconciliación en vivo (`reference/test/live.mjs` como base).
4. Playwright: escritorio y 390 px de ancho.

## 10. Módulos posteriores

- **Liquidaciones:** estimación a partir de volumen agresor y apalancamientos supuestos. No son datos del exchange.
- **Heatmap de liquidez:** requiere F6; sin grabación solo hay historia desde que se abre.
- **Agente IA:** en el vídeo lee contexto multitemporal, TPO, diario y calendario, y dibuja líneas y rectángulos. Necesita un servidor que guarde la clave de la API, herramientas con esquema (`read.tpo`, `draw.horizontalLine`…), confirmación del usuario y control de gasto. Sin herramientas de órdenes.
- **Paneles de mercado:** requieren elegir proveedores (en el vídeo, la Fed sale de Kalshi y FRED) y revisar sus licencias.
