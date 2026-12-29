# Versiones de ExaMonitor

El ejecutable no se sube a git (`agente_monitoreo/dist/` está ignorado). Esta lista es el registro de lo que se compiló en esta máquina.

La versión vigente del código es `AGENT_VERSION` en `exa_agent.py`.

| Versión | Ejecutable local | Qué cambió |
| --- | --- | --- |
| 2.15.3-flet | `dist/v2.15.3/ExaMonitor.exe` | Pestaña Inicio con notificaciones, rendimiento de 7 días y lo último que hizo la persona. Pestaña Incidencias por proyecto, con nivel, repeticiones, responsable y detalle; Tomar crea la tarea y la asigna a quien la pide. Todas las solicitudes llevan la sesión firmada, que dura 7 días y se renueva con el uso; al vencer vuelve a pedir la contraseña. En reunión ya no se lee ni se envía la ventana ni el programa. Requiere la API de Gestión con las acciones `inicio`, `incidencias`, `detalle_incidencia` y `tomar_incidencia`. |
| 2.15.2-flet | `dist/v2.15.2/ExaMonitor.exe` | Botón Reunión en la cabecera: pausa el monitoreo (sin actividad ni capturas) hasta terminarla, desde ExaMonitor o Gestión, o como máximo 3 horas. Al reanudar se descarta lo acumulado durante la reunión. En Tickets, encargado y atención tienen Mis tickets, Del equipo y Sin asignar, con contadores. Corrige editar y eliminar capacitaciones, que no enviaban la sesión del monitor. Requiere la API de Gestión con las acciones `iniciar_reunion` y `terminar_reunion`. |
| 2.15.1-flet | `dist/v2.15.1/ExaMonitor.exe` | Quien tiene el permiso Gestionar capacitaciones puede editar y eliminar capacitaciones desde el detalle del día, con confirmación antes de eliminar. Requiere la API de Gestión con las acciones `editar_capacitacion` y `eliminar_capacitacion`. |
| 2.15.0-flet | `dist/v2.15.0/ExaMonitor.exe` | Pestañas Mis tareas, Tareas del equipo (encargado y atención), Tickets y Capacitaciones, como en Gestión, con la tarea y el ticket activos fijos arriba. Tareas del equipo se agrupa por responsable, con Sin asignar primero, y tiene vistas Kanban y Lista. Mis tareas se agrupa por plazo y los tickets por origen. Cada pestaña tiene indicadores, búsqueda y filtros. Capacitaciones muestra un calendario mensual con el detalle del día. |
| 2.14.9-flet | `dist/v2.14.9/ExaMonitor.exe` | Permite programar capacitaciones para Ofsercont o Relavera y elegir un responsable del equipo según los permisos de Gestión. |
| 2.14.8-flet | `dist/v2.14.8/ExaMonitor.exe` | Corrige el icono de tickets vinculados que cerraba el detalle de tareas con error. Los tickets convertidos en tarea muestran la tarea vinculada y solo se resuelven al llegar la tarea al 100%. |
| 2.14.7-flet | `dist/v2.14.7/ExaMonitor.exe` | Selección de proyecto al crear una tarea, etiqueta en el detalle y edición según los permisos de Gestión. |
| 2.14.6-flet | `dist/v2.14.6-tabs/ExaMonitor.exe` | Pestañas Trabajo activo, Tareas del equipo y Capacitaciones. La lista sincronizada con Gestión muestra proyecto, responsable, empresa, cliente, fecha, duración y estado. |
| 2.14.5-flet | `dist/v2.14.5-review/ExaMonitor.exe` | Cabecera compacta, resumen en indicadores, filtros agrupados y tarjetas más claras. El modal de nueva tarea organiza datos, planificación, responsable y archivos en secciones; los errores llevan al inicio del formulario. Los cuadros se ajustan al ancho de la ventana. Actualización verificada con dos ejecutables PyInstaller: reemplazo real y arranque de la versión nueva. |
| 2.14.4-flet | `dist/ExaMonitor.exe` | El instalador conserva una copia de la versión anterior, la restaura si falla el lanzamiento y reinicia el ejecutable con el entorno de PyInstaller limpio. Los usuarios de 2.14.1 deben instalar esta versión manualmente porque su actualizador anterior no cerraba el proceso completo. |
| 2.14.3-flet | `dist/ExaMonitor.exe` | Tras guardar un avance, vuelve a cargar la bandeja si la API confirma el registro sin incluir la lista actualizada. Los permisos y la confirmación del guardado también requieren desplegar los cambios de la API. |
| 2.14.2-flet | `dist/ExaMonitor.exe` | La actualización interna espera a que termine el proceso, verifica el ejecutable descargado y solo reinicia tras instalarlo correctamente. |
| 2.14.1-flet | `dist/ExaMonitor.exe` | Nueva tarea: los campos (título, descripción, listas desplegables, plazo) ocupan todo el ancho del cuadro. El desarrollador ve la pestaña Sin asignar con los tickets libres y puede asignárselos (solo a sí mismo). |
| 2.14.0-flet | `dist/ExaMonitor.exe` | Nueva tarea rediseñada con formato de texto, selector de plazo (Diaria, Semanal, Mensual, Standby), calendario de fecha fin y gestión de adjuntos; layout ampliado. |
| 2.13.0-flet | `dist/ExaMonitor.exe` | Avances con apoyo opcional; tareas identificadas y filtradas por plazo (diaria, semanal, mensual, standby); selección simultánea de tarea y ticket para telemetría. |
| 2.12.2-flet | `dist/ExaMonitor.exe` | Replicados cambios de gestión: apoyo en avance, vínculo ticket-tarea, mejoras en dashboard y tickets. |
| 2.12.1-flet | `dist/ExaMonitor.exe` | Barra de progreso al subir evidencias en la creación de tareas. |
| 2.12.0-flet | `dist/ExaMonitor.exe` | Auto-actualización: detecta nuevas versiones en GitHub y permite actualizar desde la app. |
| 2.11.2-flet | `dist/ExaMonitor-2.11.2.exe` | Muestra la versión en la ventana y la incluye en el nombre del ejecutable. |
| 2.11.1-flet | `dist/ExaMonitor.exe` | El encargado consulta todas las tareas del equipo y puede filtrar por estado; solo sus asignaciones reales aparecen como trabajo activo. |
| 2.11.0-flet | `dist/ExaMonitor.exe` | Creación de tareas con asignación y adjuntos según permisos; tareas propias sin asignar visibles; pegado de imágenes y documentos en avances. |
| 2.10.0-flet | `dist/ExaMonitor-2.10.0.exe` | Tickets: fecha de asignación, avance con nota y evidencia, quien lo registró, y resuelto solo al 100%. Atención al cliente asigna sin el error de Tic_Cod y ve las tareas del equipo. |
| 2.9.0-flet | `dist/ExaMonitor-2.9.0.exe` | Encargado y atención: pestañas Asignar y Asignados, con tareas y tickets. Asignación a varias personas. El desarrollador sigue en Asignados con el filtro Todos / Tareas / Tickets. No reemplazó `dist/ExaMonitor.exe`. |
| 2.8.3-flet | `dist/ExaMonitor-2.8.3.exe` | Abre el ticket y permite marcarlo como el trabajo en curso. Muestra el origen EXA, Servicios o Relavera. No reemplazó `dist/ExaMonitor.exe` porque ese archivo estaba en uso. |
| 2.7.1-flet | `dist/ExaMonitor.exe` | Bandeja alineada con los tickets de EXA y Servicios. Quedó en el commit `7a327f9`. |
| 2.6.0-flet | — | Primera publicación del agente junto al panel. Quedó en el commit `59f0062`. |

Recompilar:

```bash
cd agente_monitoreo
py -m PyInstaller --noconfirm --distpath dist --workpath build ExaMonitor.spec
```

Si `dist/ExaMonitor.exe` está abierto, el empaquetado no puede sobrescribirlo. Cierra el programa o genera el ejecutable con otro nombre.
