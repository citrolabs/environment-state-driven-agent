<h1 align="center">Agente guiado por el estado del entorno</h1>

<p align="center">
  <strong>Que el entorno guíe al agente.</strong>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <strong>Español</strong> ·
  <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <a href="#inicio-rápido">Inicio rápido</a> ·
  <a href="docs/architecture.md">Arquitectura</a> ·
  <a href="docs/actions.md">Acciones</a> ·
  <a href="docs/adapters.md">Adaptadores</a>
</p>

En un agente que funciona mediante llamadas a herramientas, una instrucción del usuario, el resultado de una herramienta o un evento predefinido suele desencadenar una llamada al modelo. El propio agente decide cuándo observar el entorno. Por ejemplo, un agente de navegador invoca una herramienta para capturar la pantalla. Entre dos capturas, puede aparecer y desaparecer un breve aviso de «Guardado».

El [adaptador de entorno](docs/adapters.md#add-an-environment) de ESDA sigue la evolución del entorno y envía al agente las actualizaciones pertinentes sin esperar a que las solicite. Un cambio por sí solo puede desencadenar la siguiente decisión.

**Toda entrada puede entenderse como un cambio en el estado del entorno.** Queremos pasar de eventos aislados a una secuencia continua de instantáneas que el entorno envía al agente. Cada instantánea representa el estado observable completo del entorno en ese instante, incluso cuando no ocurre ningún evento.

> **El entorno evoluciona. El agente se adapta continuamente.**

```text
     [1] [2] [3] …
 El adaptador supervisa ─────── Nuevo estado ────────▶ El agente recibe el estado
           ▲                                                       │
           │                                                       ▼
        Entorno         ◀── Las herramientas actúan ──      El agente decide
```

ESDA es un marco de desarrollo de agentes de propósito general. Su primera aplicación es la automatización del navegador. [Prueba el bucle principal sin conexión](examples/offline.js).

## Del flujo casi continuo al procesamiento nativo del flujo completo

Un modelo entrenado para procesar el flujo de forma nativa podría recibir [todos los fotogramas en orden](#qué-ocurre-entre-dos-capturas-de-pantalla), incluso durante los períodos sin cambios. El propio modelo aprendería a qué prestar atención, cuándo actuar y qué hacer.

La mayoría de los modelos de lenguaje actuales aprenden a interactuar por turnos, con una entrada fija para cada respuesta. Para que el modelo pueda trabajar por turnos, ESDA selecciona qué imágenes de la secuencia enviar en cada solicitud.

**El seguimiento del entorno y la inferencia del modelo se ejecutan en paralelo.** Con `runBrowser`, mientras el modelo prepara su respuesta, el adaptador sigue capturando la pantalla a intervalos cortos y compara los fotogramas localmente. Solo envía al modelo los fotogramas clave, como la imagen que se obtiene al estabilizarse la pantalla tras un cambio importante.

El adaptador también decide si conviene interrumpir la inferencia en curso. Si el navegador cambia de página o se modifica el tamaño del área visible, el [bucle principal](src/core/loop.js) puede cancelar la solicitud y enviar otra con la última captura, el objetivo original y el historial de la conversación.

## El agente de navegador

**El agente de navegador de ESDA funciona de extremo a extremo, desde la imagen en pantalla hasta las acciones del ratón y del teclado.** El modelo recibe el contenido de la página solo mediante capturas de pantalla y comprueba el resultado de cada serie de acciones en la captura siguiente.

### ¿Por qué usar solo la visión?

Cuando pasas de una hoja de cálculo de escritorio a una en el navegador, ya sabes seleccionar un rango de celdas. Arrastras el ratón y compruebas el área resaltada. Para hacerlo, ni siquiera necesitas saber cómo representa el programa una celda.

Una aplicación puede asignar a cada celda un elemento HTML en el DOM. Otra puede dibujar toda la hoja en un solo lienzo. Una aplicación de escritorio puede exponer un árbol de controles nativos. Si el agente depende de esas representaciones intermedias, cada una puede exigir su propia capa de software para leer el estado y ejecutar acciones, además de un entrenamiento específico para que el modelo aprenda a usarla.

**La pantalla es la interfaz que comparten las tres aplicaciones.** Inspirados en [The Bitter Lesson](https://www.cs.utexas.edu/~eunsol/courses/data/bitter_lesson.pdf), de Rich Sutton, queremos entrenar un único modelo con secuencias de capturas de pantalla y acciones de distintas aplicaciones. Una forma de poner a prueba esta idea es comprobar si el modelo aprende a seleccionar celdas en una aplicación y puede hacerlo en otra que nunca ha visto.

### Cómo un cambio de página desencadena la siguiente decisión

Le pides al agente que descargue un informe. La página indica «Generando informe». Mientras el modelo decide qué hacer, el sitio redirige el navegador automáticamente a la página de descarga. **Esa redirección por sí sola [activa la siguiente llamada al modelo](docs/architecture.md#watching-during-inference).** El agente aún no ha enviado ninguna acción y el modelo ya recibe la nueva captura y puede hacer clic en «Descargar».

```text
                     Environment
                          │
      Muestreo continuo y detección de cambios
        Comprobar la validez y la estabilidad
                          │
                          ▼
               Enviar el nuevo estado
                          │
                          ▼
                        Agent
                          │
            ┌─────────────┼─────────────┐
            ▼             ▼             ▼
         Action         Idle          Done
            │             │
            ▼             │
        Ejecutar          │
            │             │
            └──────┬──────┘
                   ▼
              Environment
```

Si el informe aún se está generando cuando el modelo responde, puede devolver solo `idle`. El navegador no recibe ninguna entrada. El adaptador sigue tomando muestras y envía una nueva captura cuando la pantalla se estabiliza tras un cambio o se agota el tiempo de muestreo.

Una animación en la misma página normalmente permite que la inferencia continúe. El adaptador comprueba el destino del clic justo antes de enviarlo. Tras cada lote de acciones, la siguiente solicitud incluye una captura actualizada y un informe de los pasos ejecutados y omitidos.

> [!NOTE]
> **ESDA sigue en fase experimental.** En tareas largas, conserva el texto de la conversación pero retira las capturas más antiguas del contexto del modelo. El agente puede pasar por alto datos que solo aparecían en esas imágenes, como un precio que vio varias páginas atrás. Ante tareas que exigen un razonamiento complejo, puede insistir en acciones ineficaces o llegar a conclusiones erróneas.
>
> Antes de usar ESDA en un entorno comercial de producción, debemos mejorar su capacidad para retener información y recuperarse de los errores. También debemos comprobar su fiabilidad y seguridad en condiciones reales.

## Inicio rápido

### 1. Instala las dependencias

Instala [Node.js](https://nodejs.org/) 22.18 o posterior. Abre una terminal en la carpeta del proyecto que contiene `package.json` y ejecuta el siguiente comando.

```sh
npm ci --ignore-scripts
```

Ejecuta `npm run demo` con un modelo simulado. Verás cómo se cancela la solicitud para el muelle A y se asigna el camión al muelle B. No necesitas navegador, clave de API ni conexión a internet.

### 2. Configura el navegador y elige un modelo

> [!TIP]
> Para tareas interactivas en el navegador, recomendamos **DeepSeek Flash** como primera opción y **GPT-6.1 Terra** como segunda. En nuestras pruebas con ESDA hasta ahora, Flash ha tardado menos que los demás modelos en devolver la siguiente acción tras el envío de una captura. Así hay menos tiempo para que cambie la página.

Para probar el ejemplo del navegador, instala [ego lite](https://github.com/citrolabs/ego-lite), termina la configuración del navegador y comprueba que `ego-browser skill` muestre la guía.

Consulta los [requisitos de cada plataforma y la configuración de Windows](docs/platforms.md) para el núcleo y el adaptador del navegador.

Si ya iniciaste sesión en Codex con ChatGPT, puedes omitir las claves de API. Para usar Terra, añade `--provider codex --model gpt-6.1-terra` a los comandos de diagnóstico y de ejecución del paso 3. El modelo predeterminado de [Codex](docs/platforms.md#codex-with-chatgpt-sign-in) es GPT-6.3 Astra.

Crea una copia privada de [config.example.json](config.example.json). Si ya tienes un archivo `config.local.json`, edítalo directamente.

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

Abre **`config.local.json`** en un editor de texto. Elige un proveedor y pega su clave de API entre las comillas vacías del campo `apiKey` correspondiente. Deja el otro campo en blanco.

```json
{
  "defaultProvider": "deepseek",
  "deepseek": {
    "model": "deepseek-flash",
    "effort": "none",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "openai": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "codex": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000
  }
}
```

- Para **DeepSeek**, deja `defaultProvider` en `"deepseek"` y rellena `deepseek.apiKey`. El modelo predeterminado es `deepseek-flash`.
- Para **OpenAI**, cambia `defaultProvider` a `"openai"` y rellena `openai.apiKey`. Para usar Terra, cambia `openai.model` a `"gpt-6.1-terra"` y deja `effort` en `"auto"`.

Guarda el archivo. Git ignora este archivo local, que contiene las claves en texto plano. Mantén el archivo de ejemplo libre de credenciales.

### 3. Ejecuta tu primera tarea en el navegador

Comprueba primero la instalación local. Si ya hay una clave para el proveedor seleccionado, se comprueba su formato. El diagnóstico no abre el navegador ni llama al proveedor. También puedes introducir la clave de forma oculta al iniciar la tarea.

```sh
npm start -- doctor
```

Los siguientes ejemplos permiten hasta 20 solicitudes al modelo por ejecución, incluidos los reintentos y las cancelaciones. Una solicitud puede generar varias acciones. La ejecución termina al completar la tarea.

Este comando usa el proveedor que acabas de configurar. El proveedor recibirá la tarea y las capturas de la página de prueba.

```sh
npm start -- --rounds 20 --url https://example.com "Devuelve solo el encabezado principal tal como aparece en la página."
```

La terminal muestra el modelo, el identificador de sesión y los tiempos de cada turno. ego lite abre [example.com](https://example.com/). Si la tarea termina correctamente, verás **Example Domain** y el tiempo total en la terminal. La pestaña se cerrará automáticamente.

Para elegir un proveedor solo para esta ejecución, usa el comando que corresponde a tu clave. Se conservará la configuración predeterminada.

**DeepSeek Flash**

```sh
npm start -- --provider deepseek --model deepseek-flash --rounds 20 --url https://example.com "Devuelve solo el encabezado principal tal como aparece en la página."
```

**GPT-6.1 Terra (OpenAI API)**

```sh
npm start -- --provider openai --model gpt-6.1-terra --rounds 20 --url https://example.com "Devuelve solo el encabezado principal tal como aparece en la página."
```

Para ejecutar tu propia tarea, sustituye el texto entre comillas y cambia u omite `--url https://example.com`.

## Una decisión, varias acciones

OpenAI y DeepSeek pueden expresar una búsqueda en una sola línea del [lenguaje de acciones](docs/actions.md). [ego lite](https://github.com/citrolabs/ego-lite) comprueba cada paso y lo ejecuta en orden. Agrupar estas tres acciones ahorra dos llamadas al modelo.

```text
click 420 96 || type teclado mecánico || press Enter
```

Si el clic abre otra pestaña, se omiten los pasos restantes. El modelo recibe una captura nueva y un informe de ejecución. La referencia `step 2` indica dónde encontrar el texto original en la propuesta anterior.

```text
Executed 1/3 · click 420 96
Skipped · type (step 2) || press Enter
```

El modelo puede reevaluar la situación sin repetir el clic. Devuelve `done` con una respuesta para terminar o `ask` para ceder el control a una persona. Tras dos pulsaciones consecutivas de [teclas de navegación](docs/actions.md#navigation-keys), ESDA envía una nueva captura para que el modelo decida si hace falta una tercera.

- **Identidad de la página.** Una navegación, un cambio de pestaña o un cambio en el área visible pueden invalidar una decisión en curso. Los turnos cancelados quedan fuera de la conversación.
- **Movimiento.** ESDA compara fotogramas localmente para detectar movimientos recurrentes, como los de un vídeo. Antes de enviar una acción, el controlador comprueba la página activa y los píxeles alrededor del punto de clic.
- **Coordenadas.** Un cursor rosa y cuatro cruces de color cian sirven de referencia en cada imagen enviada al modelo. Cada cruz indica las coordenadas de su centro. ESDA ajusta el tamaño de una copia y convierte las coordenadas elegidas por el modelo a las del área visible original.
- **Historial.** Se conserva el texto de los turnos aceptados. Al llegar a 25 turnos aceptados, se retiran las imágenes de los 15 más antiguos. La siguiente solicitud incluye los últimos 10 grupos de imágenes y la observación actual.

La [guía de acciones](docs/actions.md) explica cómo desplazarse, arrastrar e introducir texto y qué comprueba el adaptador antes de ejecutar cada acción. El controlador de [Chrome](src/environments/chrome/README.md) está previsto para una versión futura.

## ¿Qué ocurre entre dos capturas de pantalla?

Imagina que el modelo recibe dos capturas y en ambas aparece «Guardar». Entre las dos, el botón cambia de **Guardar → Guardando… → Guardado → Guardar**. El informe confirma que se envió el clic. Solo los fotogramas intermedios muestran que los cambios se guardaron.

Si despliegas ESDA en tu infraestructura, puedes crear un sistema de grabación local para conservar todos los fotogramas capturados antes de seleccionar los fotogramas clave. Sitúa en una [línea de tiempo común](docs/architecture.md#from-keyframes-to-streaming-observations) las imágenes, las decisiones del modelo, las entradas reales del teclado y del ratón y los resultados de la ejecución.

Estas secuencias podrían servir para entrenar un **modelo que procese interfaces gráficas en flujo continuo de forma nativa**. En este ejemplo aprendería a esperar durante el guardado, reconocer la breve confirmación y evitar un segundo envío cuando el botón recupere su aspecto inicial.

La opción integrada `--replay` guarda una selección de capturas, respuestas, comprobaciones y tiempos para depurar la ejecución. La grabación de la secuencia completa y la exportación de datos de entrenamiento requieren una implementación propia.

## Configuración avanzada

| Proveedor                                             | Modelo predeterminado                                                          | Autenticación      | Ajuste de razonamiento                                                                                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| DeepSeek                                              | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY` | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                           |
| OpenAI                                                | [`gpt-6.3-astra`](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | `OPENAI_API_KEY`   | [`reasoning.effort = "low"` en Responses y `reasoning_effort = "low"` en Chat Completions](https://developers.openai.com/api/docs/guides/reasoning) |
| [Codex](docs/platforms.md#codex-with-chatgpt-sign-in) | `gpt-6.3-astra`                                                                | Cuenta de ChatGPT  | `low`                                                                                                                                               |

- La interfaz de línea de comandos (CLI) lee `config.local.json` del directorio de instalación de ESDA. Usa `--config PATH` para elegir otro archivo.
- La variable de entorno del proveedor elegido tiene prioridad sobre la clave local. Si no has definido ninguna de las dos, la CLI te pedirá la clave sin mostrarla mientras la escribes.
- Configura `model`, `effort` y `timeoutMs` por proveedor o usa `--model`, `--effort` y `--timeout-ms`. Con `auto`, Astra usa `low` y Terra usa `none`. Cada intento tiene un límite de 60 segundos por defecto. ESDA puede reintentar dos veces con una captura nueva.
- OpenAI usa Responses de forma predeterminada. Para usar Chat Completions, añade `--api chat`. Si indicas un servidor con `--provider openai --api chat --base-url https://your-host.example/v1`, recibirá la clave de API, la tarea y las capturas. Usa solo servidores de confianza.

## Cambiar una tarea en curso

En otra terminal de macOS o Linux, sustituye `SESSION_ID` por el identificador de la sesión. El primer comando aclara la tarea. El segundo sustituye el objetivo y borra el historial del modelo.

```sh
npm start -- --steer SESSION_ID "Usa pasos más pequeños."
npm start -- --steer SESSION_ID --replace "Detén el movimiento y describe la vista actual."
```

Las acciones ya enviadas se conservan y el presupuesto sigue acumulándose. Un [cliente de voz](docs/adapters.md#send-live-instructions) puede enviar el texto definitivo mediante `onReady` o `sendMessage`.

## Pausar, reanudar y revisar la ejecución

```sh
npm start -- --keep --replay --rounds 20 "Busca el encabezado principal de example.com."
npm start -- --resume SESSION_ID --keep --replay "He completado el paso manual."
```

Usa el segundo comando solo si la tarea está en pausa. Sustituye `SESSION_ID` por el identificador de sesión y conserva el mismo proveedor, servidor y modelo. Al reanudar, devuelves el control al agente. Si se interrumpió el envío de una acción, comprueba la página antes de usar `--verified`.

| Opción             | Efecto                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `--keep`           | Mantiene abierta la pestaña de resultados al terminar con éxito                                                           |
| `--replay`         | Guarda en HTML una cronología local con las imágenes enviadas al modelo, sus propuestas, las comprobaciones y los tiempos |
| `--single`         | Limita cada turno a una sola acción                                                                                       |
| `--no-watch`       | Desactiva las capturas durante la inferencia. Se mantienen las comprobaciones previas a cada acción                       |
| `--rounds N`       | Reduce el número de solicitudes de esta ejecución dentro del límite acumulado                                             |
| `--inline-images`  | Incluye las imágenes en la propia solicitud a DeepSeek sin subir archivos temporales                                      |
| `--directory PATH` | Cambia el directorio de las sesiones, que por defecto es `~/.esda`                                                        |
| `--help`           | Muestra todas las opciones de la CLI                                                                                      |

Cada tarea permite **500 solicitudes al modelo, 1250 entradas y 30 minutos de ejecución activa** en total, aunque la reanudes varias veces. Los reintentos y las cancelaciones cuentan. Una pausa devuelve el código de salida 2. Aunque tomes el control, canceles la tarea o se produzca un error, la CLI muestra el tiempo de ejecución acumulado, las entradas confirmadas, el consumo de tokens, la tasa de aciertos de caché y el coste estimado de DeepSeek Flash. El resumen indica cuántas solicitudes aportaron datos de consumo y precios.

## SDK de JavaScript

El paquete exporta módulos ES y declaraciones de tipos para TypeScript. Puedes ejecutar este ejemplo desde el repositorio. Crea un adaptador de modelo para cada tarea. El SDK recibe sus opciones directamente e ignora la configuración de la CLI.

```js
import { openai, runBrowser } from 'environment-state-driven-agent';

const result = await runBrowser({
  goal: 'Lee el encabezado de la página y devuélvelo.',
  url: 'https://example.com',
  model: openai({ apiKey: process.env.OPENAI_API_KEY }),
  rounds: 20,
});

console.log(result.status, result.message);
```

Puedes cambiar el modelo por `deepseek({ apiKey: process.env.DEEPSEEK_API_KEY })` o pasar tu propio entorno a [`runAgent`](docs/adapters.md). El [punto de entrada del núcleo](src/core/loop.js) funciona sin cargar las bibliotecas de procesamiento de imágenes.

## Datos y seguridad

El proveedor elegido recibe las capturas, las propuestas aceptadas, el texto del usuario y los resultados de ejecución. OpenAI recibe imágenes WebP integradas en la solicitud. Por defecto, el adaptador de DeepSeek sube cada imagen distinta una vez por ejecución, solicita que caduque al cabo de una hora e intenta eliminarla al terminar. El adaptador nunca envía la clave del modelo al proceso que controla el navegador.

Los datos locales de recuperación se guardan en texto plano y se eliminan al terminar con éxito. Las grabaciones de `--replay` son opcionales, se conservan después de la tarea y pueden contener texto sensible, capturas y respuestas rechazadas. Mantenlas en privado. Lee las [notas de seguridad](SECURITY.md) antes de usar cuentas reales.

## Demostración sin conexión y desarrollo

La [demostración sin conexión](examples/offline.js) termina con `3 requests · 1 input`. La primera solicitud se cancela, la segunda asigna el camión al muelle B y la tercera confirma el resultado.

```sh
npm run demo
```

```sh
npm run check
npm run test:ego
```

El primer comando comprueba el formato, el análisis estático, los tipos públicos, las pruebas sin conexión y la demostración. El segundo es opcional y controla un navegador local real en una página de prueba de la propia máquina mediante reglas visuales deterministas. Requiere ego lite y funciona sin clave de API.

[Hoja de ruta](docs/roadmap.md) · [Plan de evaluación](docs/benchmarks.md) · [Historial de cambios](CHANGELOG.md)

[Cómo contribuir](CONTRIBUTING.md) · [Seguridad](SECURITY.md) · [Licencia MIT](LICENSE)
