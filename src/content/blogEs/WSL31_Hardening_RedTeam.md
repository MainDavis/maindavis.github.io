---
title: "WSL como superficie de ataque: el estado del arte en 2026 (y por qué tu EDR mira para otro lado)"
date: 2026-12-19
description: "Estado del arte de WSL como superficie de ataque: ejecución Windows→WSL, punto ciego de red, datos de la distro, interop, persistencia, escalada y casos públicos. Mecanismos, artefactos y detección."
image: /images/blog/wsl2_evasion.png
tags: ["red-team", "wsl2", "offensive-security", "hardening", "windows"]
featured: true
---

***TL;DR –*** *WSL2 no es «un Linux dentro de Windows» en el sentido decorativo. Es una VM Linux de verdad, con su kernel, su red y su disco, viviendo en la workstation de cada dev que conoces, y en la mayoría de empresas nadie la monitoriza como lo que es. Este post es el estado del arte de esa superficie a finales de 2026: qué técnicas se conocen, qué artefactos dejan, qué puede ver un defensor si sabe dónde mirar, y qué está cambiando con el hardening reciente de Microsoft. Spoiler: casi todo lo interesante no es un bug. Es el producto funcionando como está diseñado.*

## Intro

Uso WSL a diario. Para mí Windows es, básicamente, un lanzador caro de terminales Linux con un Office pegado. Y como ya conté en el [post de AF_VSOCK](https://maindavis.com/es/blog/wsl2_redteam_evasion/), esa VM ligera sobre Hyper-V es un sitio muy cómodo para trabajar... y, mirado con gafas de seguridad, un sitio muy incómodo para defender.

La pregunta que me hago cada vez que caigo en una máquina de desarrollador no es si tiene WSL. Es si alguien en esa empresa ha pensado en WSL como lo que es: un segundo sistema operativo, con credenciales propias, red propia y puentes de ida y vuelta con el host. Normalmente la respuesta es no. El EDR vigila Windows. El SOC tiene reglas para Windows. Y dentro de la VM hay un Ubuntu entero haciendo su vida.

Esto no es una lectura de notas de parche, aunque WSL 3.1.0 (pre-release del 11 de diciembre, la estable sigue en 3.0.5) aparecerá donde cambia el panorama. Es un repaso a la superficie completa, técnica a técnica, con lo que se sabe en público a diciembre de 2026. Donde algo viene de análisis de terceros y no lo he verificado en el código, lo digo. Donde no he probado algo en un engagement, también.

## Por qué WSL es una superficie y no una curiosidad

WSL1, el de 2016, era una capa de traducción: las syscalls de Linux pasaban por el kernel de Windows. WSL2, desde 2019, es otra historia: una utility VM ligera sobre Hyper-V con un kernel Linux mantenido por Microsoft, y las distros viviendo dentro como entornos aislados sobre esa VM. En 2025 Microsoft abrió el código. Algunos drivers y librerías siguen siendo propietarios, pero hoy gran parte del plumbing se puede leer.

Esa arquitectura deja cuatro propiedades que, juntas, son el problema:

- **Un enclave sin sensor.** Los procesos Linux corren dentro de la VM. El EDR del host ve, como mucho, el plumbing: `wsl.exe`, `wslhost.exe`, `wslservice.exe`. Lo que pasa dentro —qué binarios, qué conexiones, qué ficheros— no aparece en la telemetría de Windows salvo que el producto tenga integración específica con WSL, que no es lo habitual.
- **Puentes en las dos direcciones.** Interop permite lanzar binarios de Windows desde Linux. Automount monta el disco de Windows en `/mnt/c` con lectura y escritura. Y desde Windows, el filesystem de la distro se sirve por `\\wsl.localhost\`. La frontera es porosa por diseño, porque si no lo fuera, nadie usaría WSL para trabajar.
- **Red propia.** La pila de red vive dentro de la VM. En modo NAT sale a través de un adaptador virtual; en modo mirrored comparte interfaces con el host. En ninguno de los dos casos Sysmon ve conexiones con un proceso de Windows detrás, porque no lo hay.
- **El botín del dev.** La distro acumula lo que el desarrollador necesita para trabajar: claves SSH, tokens de cloud, dotfiles, historiales de shell, scripts que hablan con producción. Todo en un `ext4.vhdx` sin cifrar por defecto.

*Una charla de forense de este año lo resumió con una frase que me encanta por lo deprimente que es: no existe «forense de WSL». Sin proveedores ETW propios, sin logs de texto, sin base de datos de actividad. Solo trazas indirectas en el registro y el vhdx. Volveremos a eso.*

Con ese mapa, vamos técnica a técnica.

## 1. Ejecutar dentro de la distro desde Windows: tres caminos, tres niveles de ruido

La forma obvia de cruzar de Windows a la distro es `wsl.exe`. Funciona, es legítimo, está firmado por Microsoft... y deja un proceso hijo con una línea de comandos que, si un analista la mira, cuenta la historia entera. Como artefacto es perfecto: padre, hijo, comando, timestamp. Todo en Sysmon Event ID 1.

La segunda vía es la que todo el mundo asume que es la elegante: la API oficial `WslLaunch`, expuesta por `WslApi.dll`. SpecterOps la descompiló en su [post de enero de 2026](https://specterops.io/blog/2026/01/16/one-wsl-bof-to-rule-them-all/) y encontró lo que ya es un clásico: `WslLaunch` formatea una cadena de comando y lanza `wsl.exe` con `CreateProcess`. Es decir, la API oficial hace exactamente lo mismo que harías tú a mano, con los mismos artefactos. *Gracias, Microsoft. Muy tranquilizador saber que el camino «soportado» y el camino «sospechoso» son el mismo camino.*

La tercera vía es la interesante de verdad: la interfaz COM que respalda el servicio de WSL, documentada en el `wslservice.idl` del repo abierto. Esa interfaz expone funciones de bajo nivel, entre ellas `CreateLxProcess`, que crea procesos Linux dentro de una distro sin pasar por un `wsl.exe` hijo. Sin proceso nuevo en el host, sin línea de comandos que grite. Para un defensor, la diferencia es enorme: desaparece el artefacto más fácil de cazar.

El precio, y es un precio serio, es la inestabilidad de esa interfaz. Microsoft ha cambiado la interfaz COM entre versiones reutilizando el mismo CLSID: argumentos que aparecen y desaparecen, funciones que se mueven de sitio en la vtable. Un cliente compilado contra el IDL actual puede crashear —o llamar a la función equivocada— en una instalación antigua. SpecterOps lo resolvió extrayendo los metadatos de marshalling de la `WslServiceProxyStub.dll` de cada MSI publicado, reconstruyendo los IDL por versión y eligiendo la interfaz adecuada según la versión instalada, que se puede leer del registro en `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss\MSI`. Ocho interfaces distintas y contando.

¿Qué significa esto para detección? Que las reglas basadas en «proceso raro lanzando wsl.exe» cazan el camino ruidoso y nada más. El camino COM exige telemetría sobre activación COM y llamadas al servicio, que casi nadie recoge. Y ojo con el matiz contrario: como `WslLaunch` lanza `wsl.exe` de forma legítima, hay software benigno haciendo exactamente el patrón que tu regla marca como sospechoso. Ruido en las dos direcciones. *Precioso.*

Comandos de inventario que sí deberías tener en tu playbook defensivo:

```powershell
wsl --list --verbose
reg query HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss\MSI
```

El primero te dice qué distros hay y si están corriendo. El segundo, qué versión de WSL hay instalada, que es justo el dato que decide qué interfaz COM existe en esa máquina.

## 2. Dentro de la distro: el punto ciego de red

Una vez dentro, la actividad Linux es, para el host, ruido de fondo de una VM. El caso que ya diseccioné en el [post de AF_VSOCK](https://maindavis.com/es/blog/wsl2_redteam_evasion/) es el extremo: el tráfico vsock viaja memoria a memoria por VMBus, sin tocar NDIS ni WFP, así que no hay evento de red en Windows que lo describa.

Pero no hace falta irse a vsock para estar ciego. La red normal de la distro ya es un problema de correlación:

En **modo NAT** (el clásico), la distro tiene su propia subred virtual y sale al mundo a través del host. Un sensor de red ve tráfico saliendo de la IP de la workstation. Un EDR en el host ve... el adaptador virtual moviendo paquetes, sin proceso de Windows al que atribuirlos. Si tu detección depende de «proceso X conectó a destino Y», dentro de WSL no hay proceso X. Hay una VM.

En **modo mirrored**, la distro comparte las interfaces del host y `localhost` significa lo mismo en los dos lados. Eso mejora la experiencia de desarrollo y empeora la atribución todavía más: los listeners de la distro aparecen como si fueran del host, y distinguir qué lado abrió una conexión se vuelve un ejercicio de fe. Microsoft ha ido puliendo este modo —en 3.1.0 hay arreglos de DNS, NAT, políticas de firewall y estabilidad en mirrored—, pero pulir la conectividad no es lo mismo que dar visibilidad.

La charla de Azersky en Moscow Forensics Day 2026 lo pone sin anestesia: la pila de red de WSL2 está aislada dentro de la VM y Sysmon o el EDR del host no ven las conexiones. No es que las vean mal. Es que no están en su mundo.

¿Qué puede hacer un defensor? Mirar la red desde fuera del endpoint (proxy, DNS, NetFlow) y asumir que la atribución a proceso se pierde; o meter telemetría dentro de la distro, que casi ninguna empresa hace porque la distro se considera «del dev». Esa segunda frase es, en mi experiencia, el verdadero agujero: no técnico, organizativo.

## 3. Los datos de la distro, accesibles desde Windows sin entrar

Esta es la técnica menos glamurosa y, en máquinas de desarrollador, probablemente la más rentable de todas. No hace falta ejecutar nada dentro de la distro para leer su contenido. Desde la sesión de Windows del usuario hay dos caminos:

El primero es la share `\\wsl.localhost\<distro>\`, servida por el servidor Plan 9 (9p) que corre en el guest. El Explorador de archivos la abre como si fuera una carpeta más. El segundo es el disco en sí: un `ext4.vhdx` en la carpeta `LocalState` del paquete de la distro, legible con los permisos del usuario de Windows y sin cifrado por defecto.

Lo que suele vivir ahí dentro ya lo sabes: claves SSH (a menudo sin passphrase, porque «es solo para trabajar»), credenciales de cloud en `~/.aws` o equivalentes, tokens en dotfiles y variables de entorno, `.bash_history` con comandos contra sistemas reales, repos con secretos en el historial de git. SpecterOps lo dice en su post sin rodeos: en las máquinas de dev donde caen en red teams, la distro trae claves sin proteger y credenciales en dotfiles «de serie».

Para detección, el problema es que leer ficheros de tu propia distro desde tu propia sesión es indistinguible de trabajar. No hay evento que grite. La mitigación real no es una regla: es higiene. Passphrases en las claves, credenciales de corta duración, secretos fuera de dotfiles, y asumir que quien tenga la sesión de Windows tiene también la distro entera. Porque la tiene. Ver la sección de escalada para el remate.

Y un detalle de arquitectura que conecta con el hardening reciente: ese servidor Plan 9 que sirve el filesystem al host escucha en un canal vsock. En WSL 3.1.0, el PR [#42227](https://github.com/microsoft/WSL/pull/42227) hace que rechace conexiones que no vengan del host, y hay parches vecinos validando UIDs en el `Tattach` de 9p y permisos al abrir directorios. Traducción: hasta hace nada, un proceso dentro del guest podía presentarse ante ese servidor como si fuera el host. Microsoft lo ha cerrado. Que lo haya cerrado ahora te dice que la frontera 9p ha estado bajo auditoría, y que era más porosa de lo que el diseño sugiere.

## 4. Interop inverso: el ELF que habla con Windows

En la otra dirección, un proceso Linux puede lanzar binarios de Windows directamente: escribes el nombre de un `.exe` en la distro y Windows lo ejecuta, gracias al mecanismo de interop basado en `binfmt_misc`. Para el EDR del host, el padre de ese proceso Windows es el plumbing de WSL —en la práctica, actividad que se atribuye a procesos del sistema como `dllhost.exe`—, no el binario Linux que lo originó. La cadena de procesos que un analista reconstruye tiene un eslabón que dice, básicamente, «WSL hizo algo».

Súmale el automount: `/mnt/c` expone el disco de Windows con lectura y escritura desde la distro. Una distro comprometida puede tocar ficheros del host, y un proceso del host puede tocar ficheros de la distro. Los dos sistemas comparten filesystem en la práctica, aunque en el papel sean mundos separados.

Desactivar ambas cosas es posible y está documentado por Microsoft en la configuración de WSL: dos ajustes en `/etc/wsl.conf` apagan interop y automount. Casi nadie lo hace, porque apagarlo rompe el flujo de trabajo que justifica WSL en primer lugar. Ahí está la tensión de fondo de todo este post: cada puente que hace WSL útil es un puente que hace la frontera irrelevante. No hay parche para eso. Hay decisiones de configuración que casi ninguna empresa toma.

Para un defensor, la señal útil aquí es el proceso Windows cuyo ancestro es el plumbing de WSL y que hace cosas que un dev no haría desde una terminal Linux. Elastic, por ejemplo, mantiene reglas públicas de ejecución vía WSL y de cambios en el filesystem del host originados en WSL. Existen. La pregunta es si tu SOC las tiene activadas y ajustadas, o si están en la carpeta de «reglas que venían por defecto y nadie miró».

## 5. Persistencia asociada a distros: el registro Lxss no miente

WSL permite importar una distro desde un tarball con `wsl --import`. Eso es una feature legítima para llevar tu entorno de un sitio a otro. También significa que una distro entera —con el contenido que sea— puede registrarse en una máquina sin que parezca instalación de software: sin instalador, sin servicio nuevo, sin entrada en «Programas y características» que llame la atención. Queda dormida hasta que algo la arranca.

Pero deja rastro, y es un rastro muy concreto: el registro. Cada distro se registra bajo `HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss\`, con valores como `DistributionName`, `BasePath` y `PackageFamilyName`. Elastic tiene una regla pública, «Windows Subsystem for Linux Distribution Installed», que vigila exactamente cambios en `PackageFamilyName` bajo esa clave, porque una distro nueva apareciendo en una máquina es un evento que merece una mirada. Es de las pocas detecciones de WSL que son baratas, precisas y con pocos falsos positivos si tu parque de distros está homologado.

Inventario defensivo básico:

```powershell
reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss /s
```

Eso te lista las distros registradas para el usuario, dónde vive cada vhdx y con qué nombre. Si aparece una distro que tu equipo no reconoce, tienes una conversación pendiente con esa máquina.

La persistencia «de dentro» —lo que la distro hace cuando arranca, vía su init, systemd si está activado, o ficheros de shell— vive dentro del vhdx, donde el EDR del host no mira. Y la persistencia «de fuera» que relanza la distro periódicamente deja artefactos clásicos de Windows (tareas programadas, claves Run) apuntando a `wsl.exe`, que sí son cazables con reglas de toda la vida. El punto débil sigue siendo el mismo: lo que pasa dentro del vhdx es territorio sin sensor.

## 6. Escalada: root en la distro no es una frontera, y los CVEs tampoco ayudan

Empecemos por lo que no es un bug: desde la sesión de Windows del usuario, entrar en la distro como root no pide contraseña. Es el comportamiento documentado de WSL, pensado para que el dev administre su entorno. La consecuencia de seguridad es que los permisos Unix dentro de la distro no protegen nada frente a quien ya tiene la sesión de Windows. La distro no es un compartimento. Es una carpeta con un kernel dentro.

A partir de ahí, la escalada «de verdad» —de la distro o del usuario al host— ha venido por dos vías históricas: bugs en el plumbing que cruza la frontera, y bugs del kernel Linux que corre en la VM.

Del plumbing, WSL 3.1.0 es una buena foto de dónde estaba la superficie: una named pipe de `wsl --debug-shell` cuyo nombre derivaba de forma predecible del SID (PR [#42397](https://github.com/microsoft/WSL/pull/42397) la pasa a nombre aleatorio), el servidor Plan 9 aceptando conexiones del lado equivocado, use-after-free en el resolver DNS, en el watcher del registro y en helpers de variables de entorno, operaciones de registro sin impersonation, y un `RegisterDeviceHost` que no comprobaba que el PID coincidiera con el llamante. Cada canal que cruza la frontera —DNS, registro, entorno, 9p, COM— es código procesando datos del otro lado. Ese código ha tenido bugs de memoria hasta ayer, literalmente.

Y está el servicio. `wslservice.exe` es un proceso firmado por Microsoft que orquesta todo el invento en el host. En 3.1.0, el PR [#41891](https://github.com/microsoft/WSL/pull/41891) activa Arbitrary Code Guard a nivel de servicio, para que el proceso nazca con W^X y no haya ventana de inyección durante su arranque. El matiz, según análisis de terceros del instalador que no he verificado en el diff: la activación estaría condicionada a builds de Windows 27841 o superiores, por encima de las builds actuales de Windows 11 24H2/25H2. Si eso es así, en el parque real de hoy el parche existe en el changelog y todavía no protege. *Hardening aspiracional, mi género favorito.*

Del kernel, el ejemplo reciente que todo el mundo cita es Copy Fail (CVE-2026-31431), un LPE del kernel Linux en la ruta `AF_ALG`/`algif_aead` que se demostró explotable sin modificar en WSL2 con el kernel de Microsoft de entonces, y que entró en el catálogo KEV de CISA. La lección no es el CVE concreto, que ya tiene parche: es que la distro ejecuta código de terceros todo el día —`npm install`, `pip install`, scripts de build— y un LPE de kernel convierte «código como usuario en la distro» en «root en la distro», con `/mnt/c` y el interop esperando al otro lado. Root en WSL no es administrador de Windows. Pero con los puentes abiertos, la distancia es más corta de lo que a nadie le gustaría.

La cadencia de CVEs de escalada local en WSL tampoco es tranquilizadora: solo en el Patch Tuesday de octubre de 2026 hubo tres (heap overflow, use-after-free y una race TOCTOU, todos 7.8), y en diciembre otro use-after-free con escalada a SYSTEM (CVE-2026-105730). No es que WSL sea especialmente frágil; es que es mucho código privilegiado parseando entradas de un entorno que el usuario controla. Esa combinación siempre produce CVEs. La defensa es aburrida y efectiva: WSL actualizado, Windows actualizado, y no tratar la distro como zona de confianza.

## 7. Casos públicos: esto ya no es teoría

Durante años, el abuso de WSL fue cosa de blogs de red team y charlas. Ya no.

La charla de Azersky recoge dos casos recientes. El primero, de principios de febrero de 2026: afiliados de Qilin entraron por RDP o con un RAT ya presente, activaron o desplegaron WSL en la máquina, y ejecutaron el ransomware en formato ELF dentro del entorno Linux. Como el filesystem de Windows está montado en la distro, el ELF cifró los ficheros de usuario en NTFS desde dentro de la VM. El cifrado, visto desde Windows, no lo hizo un proceso de Windows. *Esa frase debería estar enmarcada en más de un SOC.*

El segundo, de agosto de 2026: un stealer distribuido vía typosquatting en npm, con paquetes cuyos nombres diferían por transposición de caracteres. El código malicioso aterriza donde aterriza todo el código de npm en una máquina de dev: en la distro, como usuario, con acceso a todo lo que la distro guarda y a los puentes hacia el host.

Fíjate en el patrón de los dos casos: nadie explotó un 0-day de WSL. Usaron WSL como lo que es —un entorno Linux funcional dentro de Windows— porque eso ya les daba evasión de sensores pensados para PE, acceso al filesystem del host y una red que el EDR no correlaciona. La técnica es el producto.

*Y un aviso de higiene intelectual que hace la propia charla y que suscribo: circulan listas de «grupos que usan WSL» con nombres famosos que no se sostienen en ninguna fuente. Si tu informe de amenazas cita a tres APT usando WSL y no puedes enlazar ni un caso, tu informe es literatura.*

## La tabla que me habría gustado tener

| Técnica | Artefacto principal | Detección hoy |
|---|---|---|
| Ejecución vía `wsl.exe` / `WslLaunch` | Proceso hijo con línea de comandos (Sysmon 1) | Reglas de proceso; ruido por uso legítimo |
| Ejecución vía COM `CreateLxProcess` | Activación COM contra el servicio; sin hijo `wsl.exe` | Casi nadie recoge esa telemetría |
| Actividad y red dentro de la distro | Tráfico sin proceso Windows asociado | Solo red externa (proxy/DNS/NetFlow) o sensor en la distro |
| Lectura de datos vía `\\wsl.localhost` / vhdx | Acceso a ficheros con la sesión del usuario | Indistinguible del trabajo normal; higiene de secretos |
| Interop ELF → binarios Windows | Proceso Windows con ancestro en el plumbing de WSL | Reglas tipo Elastic de ejecución vía WSL |
| Importación de distro | Registro `Lxss\*\PackageFamilyName`, vhdx nuevo | Regla pública de Elastic; barata y precisa |
| Persistencia dentro del vhdx | Ninguno visible desde el host | Sin sensor en la distro, invisible |
| Escalada por bugs del plumbing/kernel | Crashes de `wslservice`/`wslhost`, CVEs | Parcheo; la cadencia de CVEs es constante |

## Qué debería monitorizar un defensor (y hacia dónde va esto)

Si tuviera que quedarme con lo accionable, sería esto. Inventario: saber en qué máquinas hay WSL, qué distros y qué versión, porque sin eso todo lo demás es decoración. Registro: alertar de distros nuevas vía la clave Lxss, que es la detección con mejor relación señal/ruido de todo el tema. Procesos: reglas para `wsl.exe` lanzado por padres raros y para procesos Windows cuyo ancestro sea el plumbing de WSL, aceptando que habrá ruido legítimo que ajustar. Configuración: decidir de forma consciente si interop y automount están encendidos en tu parque, en vez de descubrirlo en un incidente. Y secretos: asumir que la distro es legible por quien tenga la sesión, y tratar las credenciales que viven ahí en consecuencia.

¿Y Microsoft? La dirección es clara y, sinceramente, es la correcta: auditar la frontera host/guest y cerrar los canales que no deberían estar abiertos —Plan 9 solo desde el host, pipes no predecibles, ACG en el servicio, validación de identidad en llamadas COM—. Cada release tapará otra esquina del plumbing. Lo que no va a desaparecer es el centro: interop, automount, red propia y un disco sin cifrar son las features que venden WSL. El día que eso cambie por defecto, este post quedará obsoleto y yo estaré encantado de escribir el siguiente.

Hasta entonces, mi resumen de operador es el de siempre: si caigo en una máquina de desarrollador con WSL, ya sé dónde voy a pasar la tarde. Y si defiendo una, ya sé dónde debería estar mirando.

*Future work, por si alguien se anima: la interfaz COM también expone instalar distros, así que en teoría se podría llevar una distro a hosts que ni siquiera tienen una. SpecterOps lo dejó apuntado en enero. Que yo sepa, nadie lo ha publicado todavía.*

## Referencias

- [One WSL BOF to Rule Them All – SpecterOps](https://specterops.io/blog/2026/01/16/one-wsl-bof-to-rule-them-all/) — `WslLaunch`, COM `CreateLxProcess` y el caos de versiones.
- [Release notes oficiales de WSL 3.1.0](https://github.com/microsoft/WSL/releases/tag/3.1.0) — PRs de hardening citados.
- [#42397 – Use a random name for the debug shell named pipe to prevent hijacking](https://github.com/microsoft/WSL/pull/42397)
- [#42227 – Refuse plan9 connections that don't originate from the host](https://github.com/microsoft/WSL/pull/42227)
- [#41891 – Enable Arbitrary Code Guard at the service level](https://github.com/microsoft/WSL/pull/41891)
- [DFIR vs WSL – Vladislav Azersky, Moscow Forensics Day 2026](https://2026.moscow-forensics-day.workers.dev/en/summary/09-azersky) — artefactos, casos Qilin y npm.
- [Windows Subsystem for Linux Distribution Installed – Elastic](https://www.elastic.co/docs/reference/security/prebuilt-rules/rules/windows/defense_evasion_wsl_registry_modification) — regla sobre la clave Lxss.
- [Configuración avanzada de WSL – Microsoft Learn](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) — interop, automount y modos de red.
- [Red Team con WSL2: punto ciego en la monitorización de red](https://maindavis.com/es/blog/wsl2_redteam_evasion/) — mi post anterior sobre AF_VSOCK.
