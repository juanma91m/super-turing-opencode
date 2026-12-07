# Qué se comparte entre los cuatro CLI

Una fuente por capacidad no implica un permiso, renderer o formato de
configuración compartido. Los adaptadores registran las capacidades aprobadas
en su formato nativo; no copian el contenido ni componen roles de OpenCode.

| Capacidad | Fuente común | Qué queda por cliente |
|---|---|---|
| Skills generales portables | `skills/<id>/SKILL.md` en Core, con IDs revisados en `skills.json` | Descubrimiento, permisos y precedencia. El catálogo no instala ni anuncia skills. |
| Guías y contexto | Core para la guía portable; AUNE para mapa, política y bloque de entrada; cada producto para su dominio | Las guías nativas conservan sus reglas y límites. La proyección de AUNE se genera desde la plantilla del owner. |
| Knowledge | El addon usa el mismo binario Engram y wrapper de búsqueda Qdrant; un catálogo define la lectura Engram | OpenCode conserva sus roles y herramientas adicionales; los adaptadores exponen seis lectores y una búsqueda de corpus. |
| Context7 / Playwright | Runtimes gestionados por Core | Los tres externos comparten el mismo puente por capacidad. Playwright externo es inspección headless; no hereda el flujo asistido de OpenCode. |
| CodeGraph | Addon, motor pineado e índices existentes | Puente externo común para `explore` en raíces exactas; OpenCode mantiene controles y lifecycle nativos. |
| Ticketing | AUNE mantiene la política; Ticketing mantiene los encabezados de ambos artefactos en su skill nativa y verifica las proyecciones en comando, skill externa y helper. | OpenCode conserva comandos y broker nativos; Codex/Claude reutilizan ese broker. `agy` usa una proyección del helper por el sandbox, no otra implementación mantenida a mano. |
| Documents | Addon Documents y runtime | El puente externo sigue siendo un piloto, no parte del uso habitual. |

## Skills: enlazar la fuente, no importar el stack

En una adopción explícita, `link-skills.mjs` enlaza sólo los IDs del catálogo
desde el punto de descubrimiento nativo de cada CLI. No inicia ningún cliente.
No enlazar el árbol `skills/` completo, un perfil, ni el `HOME` de un cliente
desde otro. OpenCode sigue empaquetando `skills/` con su propio release. Un
cliente que no pueda leer el enlace necesitará una proyección gestionada o
deberá omitir la skill; no ampliar permisos para resolver el enlace.

`check` informa el plan sin escribir. `apply` conserva enlaces correctos,
agrega los que faltan y sólo sustituye copias equivalentes o enlaces
equivalentes al árbol legacy conocido. Si hay un override, un directorio con
recursos propios o un enlace ajeno, detiene el lote de ese cliente. No
ejecutar instaladores legacy para hacerlo: también actualizan hooks,
comandos y registro MCP.

```bash
node v2/general/cross-cli/link-skills.mjs check codex "$HOME"
node v2/general/cross-cli/link-skills.mjs apply codex "$HOME"
```

Elegir `claude` o `agy` para el otro cliente. La raíz nativa de skills debe
existir previamente. El comando es de mantenimiento, no de arranque; los
enlaces ven cambios del owner sin volver a ejecutarlo.

Quedan fuera de este catálogo los procedimientos ligados a roles,
delegación, overlays, brokers, herramientas privilegiadas o publicaciones.
Cuando la parte conceptual sí sea portable, separar esa referencia del
entrypoint nativo en el addon dueño, sin convertir sus permisos en instrucciones.
Conservar las entradas de las guías nativas como están: no exigir imports
externos al arrancar ni vincular una guía a todo el perfil de otro cliente.

Validación del catálogo (no arranca clientes ni instala nada):

```bash
node --test v2/general/cross-cli/skills.test.mjs
```

## Ejemplos MCP: una receta por owner

[Context7](../../context7/cross-cli/mcp.json.example),
[Playwright](../../playwright/cross-cli/mcp.json.example),
[CodeGraph](../../../../super-turing-opencode-codegraph/v2/cross-cli/mcp.json.example),
[Knowledge](../../../../super-turing-opencode-knowledge/v2/cross-cli/mcp.json.example)
y [Documents (piloto)](../../../../super-turing-opencode-documents/v2/documenter/mcp/mcp.json.example)
mantienen un ejemplo stdio cada uno. Claude y `agy` usan el mismo JSON.
El adaptador Codex convierte ese ejemplo a TOML por stdout y conserva
sus valores nativos. Ninguno de los ejemplos escribe el registro activo.
