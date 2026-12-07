# Base de los adaptadores de uso

Ver el [mapa de reutilización y catálogo de skills portables](../general/cross-cli/README.md).

OpenCode publica el release. Codex, Claude Code y `agy` no lo instalan ni
mantienen una copia. `v2/install/active-release.mjs` valida el marcador activo,
el recibo completo y el hash del launcher; no ejecuta el launcher, no descubre
alternativas y no imprime configuración. El home de instalación se fija en el
arranque, no por argumentos de una tool generados por el modelo. Cada addon
todavía debe verificar su contrato, pins y alcance: un release válido no
autoriza una herramienta, un store ni un proyecto.

Los adaptadores viven en `super-turing-opencode-codex`,
`super-turing-opencode-claude` y `super-turing-opencode-agy`. Su función es
registrar sólo los MCP aprobados y aplicar los controles nativos necesarios.
No contienen dominio AUNE, perfiles de OpenCode, credenciales o runtimes.

## Verificación de paso 0

Desde este checkout, con Node y los tres clientes locales ya instalados:

```bash
node --test v2/install/active-release.test.mjs
python3 v2/testing/check-adapter-base.py --scratch /ruta/temporal/aprobada
```

La prueba crea un home de CLI separado, un workspace vacío y un MCP stdio
sintético con una única tool. Usa Linux/bubblewrap sin red; lo único escribible
por el cliente es el árbol temporal de la prueba (además de dispositivos
locales de la jaula). No copia perfiles, tokens o inicios de sesión. Verifica
`initialize` y `tools/list` del cliente real y repite con un marcador ausente.
En `agy`, `/mcp` en modo print termina sin iniciar turno de modelo; la prueba
comprueba el handshake sobre stdio, no el exit code del comando.

Esto comprueba descubrimiento de herramientas MCP, no permisos de shell,
paridad de roles ni workflows de los addons. La fixture no se registra en
perfiles diarios y jamás se usa con documentos o repos reales. El siguiente
paso registra Knowledge por separado, en modo lectura, con pruebas positivas
y negativas en los tres clientes antes de habilitarlo.
