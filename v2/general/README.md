# Perfil general gestionado

El perfil base se genera con `planGeneral` y se distribuye con un bundle de
configuración ligado a su revisión. `render.py` prepara las definiciones nativas
con los roles, modelos, variantes y prompts de Core. Ver [instalación desde
cero](../../INSTALLATION.md).

- `master-dev` es el agente por defecto. `planner` analiza y usa un broker de
  helpers acotados; no adquiere shell libre. Los roles de lectura no se vuelven
  escritores por cambios de permisos de una sesión.
- Los comandos de sesión usan la API pública. El mantenimiento de sesiones
  requiere alcance y confirmación explícitos; no elimina la sesión activa.
- `stack-layer-status` y `stack-layer-audit` informan fuentes, permisos y
  registro efectivo sin mostrar prompts ni credenciales. `stack-layer-scaffold`
  propone un delta para revisar, no escribe configuración de proyecto.
- Los deltas locales conservan el prompt base cuando sólo definen campos
  soportados. El auditor y las guardas consultan el rol efectivo. Ver el
  [contrato nativo](NATIVE-CONTRACTS.md) y el [playbook de overlays](../../PLAYBOOK-LOCAL-OVERLAYS.md).
- Los addons no se cargan implícitamente. Sus aportes se ensamblan con un
  [contrato explícito](COMPOSED.md), sin absorber sus datos o permisos en Core.
- Las solicitudes dinámicas del owner sólo agregan `ask`. Para plugins con
  guardas propias, un hijo privado puede archivar `owner-actions.json` junto
  al `index.ts` en su bundle. Sólo al seleccionar ese plugin en el proyecto
  físico indicado, `master-dev` recibe `allow` para las acciones exactas
  prefijadas por el nombre del proyecto. No se admiten colisiones, recortes
  locales ni roles reemplazados. El owner debe verificar la selección, el
  actor directo, la confirmación de cada operación y el registro efectivo.
  El formato `version:2` admite varias `locations` físicas sin unir sus
  permisos. Los nombres exactos pertenecen al namespace del plugin archivado.
  `guarded` se limita a `master-dev`; `read` es el subconjunto de lectura
  revisado por el owner que comparte con `planner`. No habilita peticiones
  dinámicas de planner ni shell. Una fila `personal:true` sólo aplica en el
  HOME exacto del operador, sin proyecto y sin acciones compartidas.
- `opencode-stack.local-file-links` se carga sólo en la TUI. Cada bloque
  `opencode-local-file` contiene una ruta absoluta y ofrece **Abrir archivo**.
  El clic delega al escritorio (`gio open`) dentro o fuera del proyecto, sin
  visor ni permisos de agente nuevos. No abre URLs, rutas de credenciales
  conocidas, ejecutables ni archivos especiales. Conserva `opencode-review-report`
  para el historial. Sin TUI compatible la ruta sigue siendo copiable.
- `/tareas-delegadas` (`/bg-tasks`) abre un panel de sólo lectura de las
  sesiones hijas de la familia actual. No agrega un segundo motor, permisos
  ni persistencia. La skill `delegacion-nativa-opencode` describe el handoff
  de worktree antes de integrar cambios aprobados. El alias no requiere el
  antiguo addon Background.
- El arranque gestionado comprueba plugins y agentes, pero no espera a que
  conecten los MCP. Cada servidor queda disponible por separado; `/mcps`
  permite ver su estado. El diagnóstico completo puede esperar el catálogo,
  sin que eso se convierta en requisito para abrir la TUI.

## Revisión selectiva opcional

`planGeneral` y `prepareGeneral` aceptan `selectiveReview: true` (por defecto
desactivado). El padre `code-reviewer` conserva el veredicto, el informe y los
IDs. Sólo él recibe los cinco destinos adicionales de revisión: seguridad,
UX, correctitud, consistencia y pruebas. Son subagentes de lectura, sin shell,
edición ni delegación. El padre usa la variante alta si partía de media y los
especialistas conservan el modelo de partida. Knowledge sólo aporta destinos
si están disponibles. Las guardas del plugin se empaquetan y verifican con
los demás assets antes del arranque.

Esta opción no incluye cuentas ni escrituras remotas. Sólo una contribución
explícita que gestione **ambas** herramientas `review-pr-comment` y
`review-pr-approve` para el revisor puede incorporar el cierre confirmado.
Sin ella siguen vigentes las restricciones originales de publicación.
Los criterios de producto corresponden a la capa organizacional.
Pruebas: `node --test v2/general/test/selective-review.test.mjs`.

## Verificar

`opencode debug config` muestra las fuentes que carga el runtime. Para validar
la instalación base, usá la [prueba con HOME temporal](../../INSTALLATION.md#repetir-la-prueba-en-un-home-temporal).

Regresión de arranque con `tmux` y el binario oficial (no el launcher gestionado):

```sh
OPENCODE_TEST_MCP_STARTUP_TUI=/ruta/al/binario/oficial/opencode \
  node --test v2/general/test/mcp-startup-tui.test.mjs
```

La prueba usa un perfil temporal y MCP sintéticos; no abre sesiones reales.
