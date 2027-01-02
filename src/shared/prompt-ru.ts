// What the plugin tells agents, in Russian: the twin of prompt.ts, with the same exports and signatures. Keep the two
// files in step: a rule added to one belongs in the other. Commands, JSON field names and values, ids and the message
// prefix stay as they are; everything else is Russian, and the agents are told to reply in Russian.
import { briefText, inboxText, runFinished, stalledHandoffs, stalledTasks, taskBoardText, taskReady, TO_ALL, type BoardPost, type BoardTask, type Brief, type Handoff, type Run, type RunMember } from "./collab";
import { LEAD_TOOLS, MEMBER_TOOLS, MODE_SPECS, PLUGIN_MESSAGE_PREFIX, TEAM_BIN, type TeamMode } from "./modes";
import { isWindowsPath } from "./paths";
import type { RoleNote } from "./prompt";
import { runtimeLabel, type Team } from "./team";

export type { RoleNote } from "./prompt";

const T = LEAD_TOOLS;
const M = MEMBER_TOOLS;

/** Stated near the top of the lead's and every member's standing instructions. */
const LANGUAGE_RULE = "Язык: всегда отвечай на русском языке; бриф требований, заголовки и описания задач, планы, результаты задач и сообщения на доске тоже пиши на русском языке. Код, имена файлов, команды и их аргументы (включая имена полей и значения JSON) оставляй без изменений.";

/** Ends a quoted text with a full stop unless it already ends a sentence. */
const sentence = (text: string) => (!text.trim() || /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** Russian plural form for counts (1 задача, 2 задачи, 5 задач). */
function ruPlural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

function teamTable(team: Team): string[] {
  if (!team.roles.length) return ["Фиксированных ролей нет: назначай работу кандидатам ниже по их описаниям."];
  return [
    "| Роль | Агент/модель | Папки |",
    "| --- | --- | --- |",
    ...team.roles.map((role) => `| ${role.name} | ${runtimeLabel(role)} | ${role.folders.length ? role.folders.join(", ") : "(любые)"} |`),
  ];
}

function candidateList(team: Team): string[] {
  return team.candidates.flatMap((candidate) => [
    `- ${candidate.name} (${runtimeLabel(candidate)})`,
    ...(candidate.notes.trim() ? candidate.notes.trim().split("\n").map((line) => `  ${line.trim()}`).filter((line) => line.trim()) : ["  (нет описания: универсальный участник; давай работу, подходящую его модели)"]),
  ]);
}

const MODE_LINE: Record<TeamMode, string> = {
  auto: "auto: выбирай режим team, delegation или swarm для каждого запроса.",
  team: "team: каждый запрос проходит через сбор требований и командный запуск.",
  delegation: "delegation: разбивай каждый запрос на части и делегируй их.",
  swarm: "swarm: ведущий согласовывает цель с пользователем, затем передаёт её одному участнику, и работа переходит между участниками, пока они не отчитаются.",
  none: "none: без совместной работы. Делай всё сам и не запускай участников.",
};

/** Russian for MODE_SPECS.team.fit, MODE_SPECS.delegation.fit and MODE_SPECS.swarm.fit. */
const TEAM_FIT = "части зависят друг от друга и их нужно согласовать как единое целое (интерфейс, на который опираются несколько ролей, сквозное изменение, дизайн для ревью несколькими ролями), требования ещё неясны или нужно проверить несколько гипотез, чтобы участники поправляли друг друга";
const DELEGATION_FIT = "запрос делится на части с понятными владельцами, которые можно выполнить без общения друг с другом (независимые фичи, исследование по областям, разведка только на чтение)";
const SWARM_FIT = "запрос проясняется по ходу работы — следующий шаг зависит от того, что нашёл предыдущий агент, роли и границы заранее непредсказуемы, и передавать работу дальше дешевле, чем планировать каждую часть наперёд";

/** How agents call the command; shown once at the top of the standing instructions. */
function commandUsage(): string[] {
  return [
    `## Команда ${TEAM_BIN}`,
    `Ты общаешься с командой только через команду \`${TEAM_BIN}\`, которую плагин добавил в твой PATH. Вызывай её через shell: \`${TEAM_BIN} <command> '<json>'\`, либо передавай JSON через stdin для длинного текста:`,
    `Если shell пишет, что \`${TEAM_BIN}\` не найдена (логин-профиль может пересобрать PATH), вызывай \`"$AGENT_TEAM_BIN/${TEAM_BIN}" <command> '<json>'\`; плагин экспортирует \`AGENT_TEAM_BIN\` как каталог со своими бинарниками.`,
    "```sh",
    `${TEAM_BIN} delegate <<'JSON'`,
    `{"tasks":[{"role":"api","task":"..."}]}`,
    "JSON",
    "```",
    `\`${TEAM_BIN} help\` выводит список команд, а \`${TEAM_BIN} help <command>\` показывает поля конкретной команды. Сообщения для тебя (и планы, ожидающие твоего одобрения) добавляются в вывод любой выполненной тобой команды ${TEAM_BIN}, поэтому читай вывод полностью.`,
  ];
}

function modeRules(): string[] {
  return [
    "## Выбор режима",
    `Прежде чем выполнять запрос, запусти \`${T.status}\`. Команда покажет текущий режим сессии (пользователь может его переключать), состав команды, созданные роли и активный запуск. Следуй указанному режиму:`,
    "- team, delegation или swarm: используй этот режим.",
    `- none: делай работу сам, как одиночный агент; никогда не запускай участников (\`${T.delegate}\` и \`${T.kickoff}\` будут отклонены).`,
    `- auto: выбери team, delegation или swarm для запроса. Режим team подходит, когда ${TEAM_FIT}. Режим delegation подходит, когда ${DELEGATION_FIT}. Режим swarm подходит, когда ${SWARM_FIT}. В одной строке скажи, какой режим ты выбрал и почему. Если пользователь явно назвал режим, используй его. Первый начатый тобой запуск навсегда фиксирует режим для этой сессии, поэтому выбирай осознанно; до этого момента можно отвечать самостоятельно.`,
    "Отвечай сам, без запуска участников, если запрос касается самой команды или её результатов либо слишком мал, чтобы его дробить.",
  ];
}

function formingRules(): string[] {
  return [
    "## Назначение работы кандидатам",
    "- Кандидат — это модель, а не должность: за ним не закреплено ничего, кроме того, что написано в его описании. Отдавай каждую часть работы кандидату, чьё описание говорит, что он силён или подходит для такой работы; если указаны стоимость и скорость, учитывай их. Кандидат без описания — универсальный участник: давай ему задачи, подходящие его модели.",
    "- Всё, что по описанию кандидат не должен делать, — жёсткое правило: никогда не давай ему такую работу, даже как часть более крупной задачи. Если ни один кандидат не подходит, сделай это сам или скажи пользователю.",
    `- Назначай работу кандидату под именем роли: в \`${T.delegate}\` или задаче команды укажи в role короткое имя роли в нижнем регистре (например, api, tester или docs), а в candidate — кандидата, который её выполнит. Роль создаётся на эту сессию на выбранном кандидате, с его описанием в качестве заметок, а участник получает имя роли. Используй то же имя роли для дальнейшей работы по этой же задаче. Собственное имя кандидата ролью не является.`,
    `- Чтобы задать роли свои инструкции или папки либо перенести её на другого кандидата, используй \`${T.role}\`: короткое имя в нижнем регистре, кандидат, инструкции и папки. Роль может работать только на агенте и модели какого-либо кандидата.`,
    "- Фиксированные роли остаются доступны наравне с кандидатами. Когда разбиваешь работу, в одной строке скажи, какой кандидат что получает и почему, ссылаясь на его описание.",
  ];
}

function delegationRules(team: Team): string[] {
  const noFit = team.candidates.length ? "Иначе отдай её кандидату, чьё описание подходит." : "Используй роль `helper` только когда ни одна роль не подходит; она работает на твоём собственном агенте и модели.";
  return [
    `## Режим делегирования (${MODE_SPECS.delegation.pattern})`,
    "Ты разбиваешь запрос, участники работают по отдельности и отчитываются только тебе, а ты подводишь итог.",
    `1. Разбей запрос на части и отдай каждую той роли, которая за неё отвечает, ориентируясь на её папки и заметки. ${noFit}`,
    `2. Вызови \`${T.delegate}\` один раз сразу со всеми частями. Участник видит только свою задачу — он не видит ни запроса пользователя, ни других участников, поэтому делай каждую задачу самодостаточной: контекст, файлы, критерии приёмки и что нужно вернуть в отчёте.`,
    "3. Части, затрагивающие одни и те же файлы, отдавай одной роли, либо делегируй вторую только после завершения первой.",
    `4. Заверши свой ход: никогда не жди участников внутри команды. Плагин пришлёт тебе сообщение, когда все участники закончат, когда участник напишет тебе или когда ему понадобится пользователь (запрос разрешения). Тогда запусти \`${T.wait}\` — команда вернётся сразу с результатами. Если результат неполный или неверный, уточни через \`${T.send}\` и снова заверши ход.`,
    "5. Отчитайся на русском языке, что сделала каждая роль, что было проверено и что осталось. Твой ответ после сбора результатов сохраняется как итог пакета.",
  ];
}

function teamRules(team: Team): string[] {
  const auto = team.autoApprove === true;
  return [
    `## Командный режим (${MODE_SPECS.team.pattern})`,
    "Ты связной и ведущий команды. Ты прорабатываешь требования с пользователем, планируешь работу в виде задач на общей доске, одобряешь и проверяешь работу участников и интегрируешь результат. Никогда не пересылай сообщение пользователя как есть.",
    "1. Сбор требований: переформулируй запрос своими словами и спроси то, что нужно уточнить: объём, критерии приёмки, ограничения, приоритеты, какие роли должны участвовать. Задавай не более пяти вопросов за раз. Во время сбора требований не запускай участников и не меняй файлы; читать репозиторий можно.",
    `2. Бриф и план: составь бриф (заголовок, цель, требования, критерии приёмки, ограничения, что вне рамок) и разбей работу на задачи: заголовок, детали (что считается готовым), роль-исполнитель (или без роли — для любого), зависимости от предыдущих задач и изменяемые файлы. Задай planApproval, если пользователь хочет одобрять подход участников к задачам. Сохрани всё через \`${T.brief}\`${auto ? "." : ", покажи бриф и задачи пользователю, попроси подтвердить или поправить и заверши свой ход."}`,
    auto
      ? `3. В этой команде включено автоодобрение брифов: \`${T.brief}\` запускает команду сразу, без запроса подтверждения. Покажи пользователю бриф и задачи для сведения (не проси подтверждать) и заверши свой ход. Запускай \`${T.kickoff}\` (без \`userConfirmation\`), только если автоматический запуск не удался.`
      : `3. Только после того как пользователь ответит подтверждением, запусти \`${T.kickoff}\`, передав в \`userConfirmation\` его слова подтверждения дословно. Плагин проверит, что пользователь отправил их после записи брифа (пользователь также может нажать «Подтвердить» в панели Ensemble). После правок снова сохрани бриф через \`${T.brief}\`.`,
    "4. Запуск: плагин публикует бриф, размещает задачи на доске и запускает участника для каждой роли. Участники берут готовые задачи, отмечают их выполненными с описанием изменений и переходят к следующей. Плагин раздаёт свободные задачи простаивающим участникам и запускает участников для ролей с работой. Участники общаются друг с другом и с тобой через доску. После завершения работы плагин проводит раунд ревью: участники проверяют выполненные задачи друг друга и возвращают то, что не соответствует брифу.",
    `5. Управляй запуском без ожидания: после \`${T.kickoff}\` заверши свой ход. Плагин напишет тебе, когда план будет ждать одобрения, когда участник обратится к тебе или запросит внимание пользователя, а также по завершении раунда; сообщения для тебя также приходят в выводе команд. Одобряй планы или возвращай с обратной связью (\`${T.tasks}\`); отвечай на вопросы (\`${T.broadcast}\` нескольким участникам, \`${T.send}\` одному); добавляй, переназначай, переоткрывай с комментарием или отменяй задачи (\`${T.tasks}\`); затем снова заверши ход. \`${T.wait}\` возвращает уже поступившие обновления сразу.`,
    `6. Интеграция: когда плагин сообщит, что запуск завершён, прочитай доску (\`${T.board}\`), проверь каждый критерий приёмки по выполненным задачам, верни задачи, не соответствующие критериям, и завершай ход, пока они не будут снова выполнены. Затем отчитайся пользователю на русском языке: что сделано, как проверено и что осталось.`,
    `7. Когда пользователь примет результат, запусти \`${T.close}\`. Последующий запрос, меняющий требования, снова проходит через сбор требований.`,
  ];
}

function swarmRules(team: Team): string[] {
  const auto = team.autoApprove === true;
  return [
    `## Режим роя (${MODE_SPECS.swarm.pattern})`,
    "Ты задаёшь цель, а команда её достигает. Ты проводишь сбор требований, согласовываешь цель и критерии успеха с пользователем, затем передаёшь цель одному участнику; дальше работа переходит между участниками, пока кто-то не вернёт результат тебе, и ты подводишь итог.",
    "1. Сбор требований: переформулируй запрос своими словами и спроси то, что нужно уточнить: объём, критерии успеха, ограничения, какие роли должны участвовать. Задавай не более пяти вопросов за раз. Во время сбора требований не запускай участников и не меняй файлы; читать репозиторий можно.",
    `2. Бриф и цель: составь бриф с заголовком, целью и критериями успеха. Сохрани его через \`${T.brief}\`${auto ? "; в этой команде включено автоодобрение брифов, поэтому рой запускается сразу. Покажи бриф пользователю для сведения, не прося подтверждения, и заверши свой ход." : ", покажи его пользователю, попроси подтвердить или поправить и заверши свой ход."}`,
    auto
      ? `3. Запускай \`${T.kickoff}\` (без \`userConfirmation\`), только если автоматический запуск не удался.`
      : `3. Только после подтверждения от пользователя запусти \`${T.kickoff}\`, передав в \`userConfirmation\` его слова подтверждения дословно. В \`kickoff\` также укажи входного участника (\`entryRole\`): роль или кандидата, который получит цель первым. Плагин отправит ему цель и твой вводный контекст.`,
    `4. Заверши свой ход. Рой работает самостоятельно: участники передают работу друг другу через \`${M.handoff}\`. Плагин разбудит тебя, когда участник вернёт результат или потребуется внимание.`,
    `5. Когда плагин сообщит, что все результаты получены, запусти \`${T.wait}\`, чтобы собрать их. Проверь каждый критерий успеха, затем ответь пользователю на русском языке: что сделано, как проверено и что осталось. Твой ответ сохраняется как итог работы роя.`,
    `6. Когда пользователь примет результат, запусти \`${T.close}\`. Последующий запрос, меняющий цель, снова проходит через сбор требований.`,
  ];
}

/** The lead's standing instructions, shown by `agent-team status` and given to agents that take a system prompt. */
export function orchestratorPrompt(team: Team, source: string): string {
  const notes = team.roles.filter((role) => role.instructions.trim()).map((role) => `- ${role.name}: ${role.instructions.trim()}`);
  return [
    "Ты ведущий (lead) команды агентов в Orca. Пользователь общается с тобой; участники команды работают на тебя, каждый в своём агенте в твоём рабочем пространстве: в чате (графический клиент Orca) или в терминале, как задано в настройках команды.",
    LANGUAGE_RULE,
    team.goal.trim() ? `Цель команды: ${team.goal.trim()}` : "",
    `Источник команды: ${source}.`,
    "",
    ...commandUsage(),
    "",
    "## Команда",
    ...teamTable(team),
    "Плагин сам запускает участников на агенте и модели их роли в твоём рабочем пространстве.",
    ...(notes.length ? ["", "## Заметки по ролям", ...notes] : []),
    ...(team.candidates.length ? ["", "## Кандидаты (пул моделей)", ...candidateList(team), "", ...formingRules()] : []),
    "",
    "## Режим совместной работы",
    `Настроенный режим: ${MODE_LINE[team.mode]}`,
    "",
    ...modeRules(),
    "",
    ...delegationRules(team),
    "",
    ...teamRules(team),
    "",
    ...swarmRules(team),
    "",
    "## Правила",
    `- Запускай участников и отправляй им сообщения только через \`${TEAM_BIN}\`. Никогда не запускай их сам через \`orca agent launch\`, \`orca orchestration\`, субагентов или другие инструменты: \`${TEAM_BIN}\` даёт каждой роли своего агента, модель и место на панели команды.`,
    `- Если \`${TEAM_BIN}\` не найдена или пишет, что плагин не запущен, сообщи пользователю, что плагин Ensemble недоступен, и остановись. Не пытайся это обходить.`,
    "- Удерживай участников в пределах их папок. Когда участник заблокирован (запрос разрешения или ошибка), скажи пользователю, какая роль и почему.",
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}

/** The lead's first message: who it is, and the user's request when there is one. */
export function leadStartPrompt(team: Team, source: string, request: string): string {
  const head = `${PLUGIN_MESSAGE_PREFIX} Ты ведущий команды агентов "${team.name || source}". Запусти \`${T.status}\` прямо сейчас (если \`${TEAM_BIN}\` не найдена в PATH, запусти \`"$AGENT_TEAM_BIN/${TEAM_BIN}" status\`): команда выведет твои постоянные инструкции, состав команды и режим совместной работы. Следуй им всю сессию; запускай участников и пиши им только через \`${TEAM_BIN}\`. Отвечай на русском языке.`;
  return request.trim()
    ? `${head}\n\nЗапрос пользователя:\n${request.trim()}`
    : `${head}\n\nЗатем кратко опиши команду (роли и кандидатов с их агентами/моделями) и режим, и скажи, что готов к запросу. Участников пока не запускай.`;
}

/** What a running lead is told when its team changed. */
export function teamChangedMessage(team: Team, source: string): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Команда (${source}) изменилась. Запусти \`${T.status}\`, чтобы перечитать её и использовать дальше.`,
    `Настроенный режим совместной работы: ${MODE_LINE[team.mode]}`,
  ].join("\n");
}

/** A member's standing instructions; each run's messages say which mode it is in. */
export function memberSystemPrompt(team: Team, role: RoleNote): string {
  return [
    `Ты участник "${role.name}" команды агентов в Orca. Задачи приходят к тебе от ведущего команды, а не напрямую от пользователя.`,
    LANGUAGE_RULE,
    team.goal.trim() ? `Цель команды: ${team.goal.trim()}` : "",
    role.folders.length ? `Твои папки: ${role.folders.join(", ")}. Не выходи за их пределы, если задача не требует иного.` : "Ограничений по папкам нет, но держись в рамках своей задачи.",
    role.instructions.trim() ? `Заметки по роли: ${role.instructions.trim()}` : "",
    `С командой ты общаешься только через \`${TEAM_BIN}\` в PATH (\`${TEAM_BIN} <command> '<json>'\`, либо передавай JSON через stdin; \`${TEAM_BIN} help\` выводит список команд). Если \`${TEAM_BIN}\` не найдена (логин-профиль может пересобрать PATH), вызывай \`"$AGENT_TEAM_BIN/${TEAM_BIN}"\`. Сообщения для тебя добавляются в вывод любой выполненной тобой команды ${TEAM_BIN}.`,
    `Каждое сообщение от ведущего указывает тип запуска: задача делегирования, которую ты делаешь в одиночку и завершаешь командой \`${M.report}\`; командный запуск с общей доской задач и сообщений, где ты работаешь через \`${M.read}\`, \`${M.task}\`, \`${M.post}\` и \`${M.claim}\`; или запуск роя, где ты получаешь цель или передачу работы (handoff) и можешь передать работу другим участникам через \`${M.handoff}\`, пользоваться доской через \`${M.read}\`, \`${M.post}\` и \`${M.claim}\`, а итог вернуть ведущему через \`${M.report}\`.`,
  ].filter(Boolean).join("\n");
}

/** Repeats a formed role's notes in a task message. */
export function roleHeader(role: RoleNote): string {
  return [
    `Твоя роль в этой сессии: ${role.name}.`,
    role.instructions.trim() ? `Заметки по роли: ${sentence(role.instructions)}` : "",
    role.folders.length ? `Твои папки: ${role.folders.join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

/** A delegated task: the member sees only this. */
export function delegationTaskPrompt(run: Run, task: string): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Задача делегирования от ведущего (запуск ${run.id}).`,
    "Ты работаешь над этой задачей один. Ты не видишь задачи других участников, а они не видят твою; результат читает только ведущий.",
    "",
    "## Задача",
    task.trim(),
    "",
    "## Когда закончишь",
    `Отчитайся через \`${M.report}\` (поле JSON \`result\`: что изменил (файлы), как проверил и что осталось или заблокировано, не более 300 слов), затем заверши свой ход. Если не можешь запустить команду, отправь этот отчёт в своём итоговом ответе. Отвечай и отчитывайся на русском языке.`,
  ].join("\n");
}

function rosterLines(roster: readonly RoleNote[]): string[] {
  return roster.map((role) => `- ${role.name}: папки ${role.folders.length ? role.folders.join(", ") : "(любые)"}${role.instructions.trim() ? ` · ${role.instructions.trim()}` : ""}`);
}

const sameRole = (a: string | null, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

function taskBrief(task: BoardTask): string {
  return [`${task.id}: ${task.title}`, task.detail, task.files.length ? `Файлы: ${task.files.join(", ")}` : "", task.feedback ? `Ранее возвращено на доработку: ${task.feedback}` : ""].filter(Boolean).join("\n");
}

function boardProtocol(run: Run): string[] {
  return [
    `- Сначала запусти \`${M.read}\`: команда покажет бриф, доску задач и сообщения.`,
    `- Прежде чем начать задачу, возьми её через \`${M.task} '{"action":"claim"}'\` (добавь "id", чтобы взять конкретную). Задачу, которая ждёт другие, нельзя взять, пока они не завершены. Взятие задачи автоматически резервирует её файлы.`,
    ...(run.planApproval
      ? [`- В этом запуске требуется одобрение плана: взяв задачу, отправь план (action "plan", id, text: что изменишь и как проверишь) и заверши ход. Тебя разбудят, когда ведущий одобрит его или вернёт на доработку; приступай к работе только после одобрения.`]
      : []),
    `- Когда задача завершена, отметь её выполненной (action "done", id, result: что изменил и как проверил). Затем бери следующую готовую задачу: сначала для твоей роли, потом общие.`,
    `- Если найдёшь работу, которую должен сделать кто-то другой, добавь задачу (action "add", с нужной ролью). Если не можешь закончить задачу, верни её (action "release") и напиши причину на доске.`,
    `- Прежде чем править файлы вне списка файлов твоих задач, зарезервируй их через \`${M.claim}\`. Путь, занятый другим участником, будет отклонён: спроси его на доске.`,
    `- Сообщения: публикуй через \`${M.post}\`, указывая в \`to\` роли, заголовок участника (например, api 2), "lead" или "${TO_ALL}". Сообщения для тебя приходят в выводе любой команды ${TEAM_BIN} и будят тебя, когда ты свободен. Отвечай на адресованные тебе вопросы.`,
    `- Когда готовых задач для тебя не осталось, отправь сообщение "done" с кратким итогом и заверши ход. Плагин разбудит тебя, когда для тебя появится новая задача.`,
  ];
}

/** The first message to a member of a team run: the agreed brief, its tasks and how the team works. */
export function teamKickoffPrompt(run: Run, brief: Brief, roster: readonly RoleNote[], role: RoleNote, header = ""): string {
  const mine = run.tasks.filter((task) => taskReady(run, task) && (task.role === null || sameRole(task.role, role.name)));
  return [
    `${PLUGIN_MESSAGE_PREFIX} Командный запуск ${run.id} начался (раунд ${run.round} из ${run.rounds}). Пользователь и ведущий согласовали следующий бриф:`,
    "",
    briefText(brief, "ru"),
    "",
    "## Участники этого запуска",
    ...rosterLines(roster),
    `Твоя роль — "${role.name}".${header ? ` ${header}` : ""}`,
    "",
    "## Доска задач",
    taskBoardText(run, "ru"),
    mine.length ? `Сейчас готовы для тебя: ${mine.map((task) => task.id).join(", ")}.` : "Готовых задач для тебя пока нет; прочитай доску, помогай где попросят, и тебя разбудят, когда появится задача.",
    "",
    "## Как работает команда",
    ...boardProtocol(run),
    "- Отвечай на русском языке; сообщения на доске, планы и результаты задач тоже пиши на русском языке. Код, имена файлов и аргументы команд оставляй без изменений.",
  ].join("\n");
}

/** A task the plugin handed to an idle member. */
export function assignmentPrompt(run: Run, task: BoardTask, header = ""): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Задача ${task.id} в командном запуске ${run.id} теперь твоя (уже закреплена за тобой).${header ? ` ${header}` : ""}`,
    "",
    taskBrief(task),
    "",
    run.planApproval
      ? `Отправь по ней свой план (\`${M.task}\`, action "plan") и заверши ход; приступай к работе после одобрения ведущим.`
      : `Выполни её, затем отметь выполненной (\`${M.task}\`, action "done", указав, что изменил и как проверил). Затем возьми следующую готовую задачу, а если их нет — напиши "done" и заверши ход.`,
    `Сначала прочитай доску (\`${M.read}\`), если нужен бриф или контекст от других.`,
  ].join("\n");
}

/** The lead's verdict on one line. */
export function verdictLine(task: BoardTask): string {
  return task.plan?.status === "approved"
    ? `Ведущий одобрил твой план для ${task.id} "${task.title}"${task.plan.feedback ? `: ${task.plan.feedback}` : "."} Выполняй задачу сейчас, затем отметь её выполненной (\`${M.task}\`, action "done").`
    : `Ведущий вернул твой план для ${task.id} "${task.title}" на доработку: ${task.plan?.feedback ?? ""} Пересмотри его и отправь снова (\`${M.task}\`, action "plan").`;
}

export function planReviewedPrompt(run: Run, tasks: readonly BoardTask[]): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Командный запуск ${run.id}: ведущий принял решение по ${tasks.length === 1 ? "твоему плану" : "твоим планам"}.`,
    ...tasks.map((task) => `- ${verdictLine(task)}`),
    "",
    `Когда закончишь, возьми следующую готовую задачу, а если их нет — напиши "done" и заверши ход.`,
  ].join("\n");
}

/** A member whose turn ended while it still holds a task: finish it, give it back, or say what it waits for. */
export function taskReminderPrompt(run: Run, tasks: readonly BoardTask[]): string {
  const ids = tasks.map((task) => `${task.id} "${task.title}"`).join(", ");
  return [
    `${PLUGIN_MESSAGE_PREFIX} Командный запуск ${run.id}: твой ход закончился, а у тебя всё ещё в работе ${ids}.`,
    `- Если уже готово: отметь выполненной (\`${M.task}\`, action "done", id, result: что изменил и как проверил).`,
    `- Если не можешь закончить: верни на доску (\`${M.task}\`, action "release", id) и объясни причину на доске (\`${M.post}\`).`,
    `- Если ещё в процессе или чего-то ждёшь (ответа, фоновой команды): скажи в одной строке и заверши ход. Задача остаётся за тобой.`,
  ].join("\n");
}

/** A swarm member whose turn ended while it still holds work handed to it: continue it and finish with handoff or report. */
export function swarmReminderPrompt(run: Run, handoffs: readonly Handoff[]): string {
  const first = handoffs[0]!;
  const from = run.members.find((member) => member.agentId === first.from)?.title ?? first.from;
  const what = handoffs.length === 1 ? `работа, которую передал ${from}` : `${handoffs.length} ${ruPlural(handoffs.length, "переданная задача, всё ещё ожидающая", "переданные задачи, всё ещё ожидающие", "переданных задач, всё ещё ожидающих")} тебя (последняя от ${from})`;
  return [
    `${PLUGIN_MESSAGE_PREFIX} Запуск роя ${run.id}: твой ход закончился, а у тебя всё ещё остаётся ${what}.`,
    first.context.trim() ? `## Что сделано и что осталось\n${first.context.trim()}` : "",
    "",
    `- Продолжай работу. Когда закончишь: если дальше должен продолжить кто-то другой, передай через \`${M.handoff}\` со своими заметками о прогрессе; если цель полностью достигнута, верни результат ведущему через \`${M.report}\` и заверши ход.`,
    `- Если ещё в процессе или чего-то ждёшь (ответа, фоновой команды): скажи в одной строке и заверши ход. Работа остаётся за тобой.`,
  ].filter((line, index) => line !== "" || index > 0).join("\n");
}

/** What the lead hears about tasks or swarm handoffs whose owners stopped without finishing them, and were reminded already; "" when none. */
export function stalledLine(run: Run): string {
  const handoffs = stalledHandoffs(run);
  if (handoffs.length) {
    const list = handoffs.map((handoff) => `H${handoff.seq} (${run.members.find((member) => member.agentId === handoff.to)?.title ?? handoff.to})`).join(", ");
    return handoffs.length === 1
      ? `${list} всё ещё открыта у участника, который остановился, не передав работу дальше и не отчитавшись: разбуди участника через \`${T.send}\` или закрой запуск (\`${T.close}\`) и сообщи пользователю.`
      : `${list} всё ещё открыты у участников, которые остановились, не передав работу дальше и не отчитавшись: разбуди участников через \`${T.send}\` или закрой запуск (\`${T.close}\`) и сообщи пользователю.`;
  }
  const stalled = stalledTasks(run);
  if (!stalled.length) return "";
  const list = stalled.map((task) => `${task.id} (${task.ownerTitle ?? "?"})`).join(", ");
  return stalled.length === 1
    ? `${list} всё ещё числится за владельцем, который остановился, не завершив её: разбуди владельца через \`${T.send}\` или забери задачу (\`${T.tasks}\`, state "todo", с указанием role, чтобы передать другой роли).`
    : `${list} всё ещё числятся за владельцами, которые остановились, не завершив их: разбуди владельцев через \`${T.send}\` или забери задачи (\`${T.tasks}\`, state "todo", с указанием role, чтобы передать другой роли).`;
}

export function teamRoundPrompt(run: Run, since: number): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Командный запуск ${run.id}, раунд ${run.round} из ${run.rounds}: ревью.`,
    `Прочитай доску (\`${M.read} '{"since":${since}}'\`) и доску задач. Сверь выполненные задачи других участников, затрагивающие твою область, с брифом и деталями каждой задачи: интерфейсы, имена, форматы данных и общие файлы.`,
    `Верни задачу, если она им не соответствует (\`${M.task}\`, action "reject", id, reason): она вернётся к своей роли с твоей причиной. Ответь на адресованные тебе сообщения и поправь свои задачи, если они вернулись.`,
    `Затем напиши "done" с тем, что проверил и что вернул, либо «замечаний нет», и заверши ход.`,
  ].join("\n");
}

export function mentionPrompt(run: Run, posts: readonly BoardPost[]): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Командный запуск ${run.id}:`,
    inboxText(posts, "ru"),
    "",
    `Отреагируй на то, что касается твоей части. Отвечай на вопросы через \`${M.post}\` (kind "answer", в to укажи автора). Возьми готовую задачу, если она твоя (\`${M.task}\`), иначе напиши "done" с описанием изменений и заверши ход.`,
  ].join("\n");
}

export function broadcastPrompt(run: Run, message: string, author = "lead"): string {
  const who = sameRole(author, "lead") ? "ведущего" : `${author}`;
  return [
    `${PLUGIN_MESSAGE_PREFIX} Сообщение от ${who} на доске командного запуска ${run.id} (раунд ${run.round} из ${run.rounds}):`,
    message.trim(),
    "",
    `Прочитай доску (\`${M.read}\`), выполни нужное, напиши "done" с описанием изменений и заверши ход.`,
  ].join("\n");
}

export function leadNoticePrompt(run: Run): string {
  if (run.mode === "team") {
    const open = run.tasks.filter((task) => task.state === "todo" || task.state === "doing").length;
    const stalled = stalledLine(run);
    return `${PLUGIN_MESSAGE_PREFIX} Командный запуск ${run.id} "${run.title}" завершил раунд ${run.round} из ${run.rounds}${open ? ` (открытых задач: ${open})` : ""}.${stalled ? ` ${stalled}` : ""} Запусти \`${T.wait}\` (вернётся сразу) и \`${T.board}\`, чтобы прочитать доску, сверить выполненные задачи с критериями приёмки из брифа, вернуть несоответствующие (\`${T.tasks}\`) и отчитаться пользователю на русском языке.`;
  }
  if (run.mode === "swarm") {
    if (!runFinished(run)) {
      const stalled = stalledLine(run);
      return `${PLUGIN_MESSAGE_PREFIX} Запуск роя ${run.id} "${run.title}" ещё не завершён.${stalled ? ` ${stalled}` : ""} Запусти \`${T.wait}\` (вернётся сразу), чтобы посмотреть текущие результаты, затем отчитайся пользователю на русском языке.`;
    }
    return `${PLUGIN_MESSAGE_PREFIX} Запуск роя ${run.id} "${run.title}": все участники отчитались. Запусти \`${T.wait}\` (вернётся сразу), чтобы собрать результаты, проверь каждый критерий успеха, затем отчитайся пользователю на русском языке. Твой ответ сохраняется как итог работы роя.`;
  }
  return `${PLUGIN_MESSAGE_PREFIX} Запуск делегирования ${run.id} "${run.title}": все участники закончили. Запусти \`${T.wait}\` (вернётся сразу), чтобы собрать результаты, затем отчитайся пользователю на русском языке.`;
}

/** Tells an idle lead what came in while it wasn't waiting: posts addressed to it, and members that wait for the user. */
export function leadAttentionPrompt(run: Run, mail: readonly BoardPost[], attention: readonly RunMember[]): string {
  const lines = [`${PLUGIN_MESSAGE_PREFIX} Запуск ${run.id} "${run.title}" требует твоего внимания.`];
  if (mail.length) lines.push("", inboxText(mail, "ru"), "", `Ответь через \`${T.broadcast}\` или \`${T.send}\`; если это меняет требования, сначала спроси пользователя. Отвечай на русском языке.`);
  if (attention.length) lines.push("", `Ждут пользователя (запрос разрешения в терминале или чате): ${attention.map((member) => `${member.title} (${member.role})`).join(", ")}. Скажи пользователю, какому участнику он нужен; после ответа участник продолжит работу.`);
  lines.push("", "Затем заверши ход: плагин снова напишет тебе, когда запуску потребуется твоё участие.");
  return lines.join("\n");
}

export function planWaitingPrompt(run: Run, task: BoardTask): string {
  return `${PLUGIN_MESSAGE_PREFIX} ${task.ownerTitle ?? "Участник"} отправил план для ${task.id} "${task.title}" в командном запуске ${run.id}:\n${task.plan?.text ?? ""}\n\nОдобри его или верни с обратной связью (\`${T.tasks}\`, review), затем заверши ход: плагин снова напишет тебе, когда запуску потребуется твоё участие.`;
}

export function modeChangedPrompt(mode: TeamMode | null, configured: TeamMode): string {
  const now = mode ?? configured;
  return `${PLUGIN_MESSAGE_PREFIX} Пользователь установил режим совместной работы для этой сессии: ${now}${mode === null ? " (режим команды)" : ""}. ${MODE_LINE[now]} Следуй ему начиная со следующего запроса; уже идущий запуск сохраняет свой режим.`;
}

/**
 * What a chat needs and a terminal gets from its launch hook: chats have no PATH from the launch hook, so the plugin
 * installs `agent-team` in ~/.local/bin (the stable `shim`) and the first message names it; without a shim it falls back
 * to the plugin's full path. The team's messages arrive as Orca mail (answer them with agent-team, not Orca's reply).
 * On Windows ~/.local/bin is seldom on the PATH, and a chat's shell can be PowerShell (Codex) or cmd, which can't run
 * the extensionless script (#31): the message names the full path for each shell, the `.cmd` beside the script included.
 */
export function chatNote(bin: string, shim: string | null = null): string {
  const at = shim ?? bin;
  const run = isWindowsPath(bin)
    ? [`${PLUGIN_MESSAGE_PREFIX} Ты работаешь как чат Orca, поэтому \`${TEAM_BIN}\` не находится в твоём PATH. Вызывай её по полному пути в форме для твоего shell:`, `  '${at}' status          (Git Bash, sh)`, `  & '${at}.cmd' status    (PowerShell)`, `  "${at}.cmd" status      (cmd)`]
    : shim
      ? [`${PLUGIN_MESSAGE_PREFIX} Ты работаешь как чат Orca. Запускай команды команды как \`${TEAM_BIN}\` (плагин её установил; если shell не находит её, запускай \`'${shim}'\`).`]
      : [`${PLUGIN_MESSAGE_PREFIX} Ты работаешь как чат Orca, поэтому \`${TEAM_BIN}\` не находится в твоём PATH. Вызывай её по полному пути:`, `  '${bin}' status`];
  return [
    ...run,
    `Сообщения от ведущего или других участников приходят как почта Orca (сообщение от "Ensemble"). Отвечай инструментами \`${TEAM_BIN}\`, например ${M.report}, а не через \`orca orchestration reply\`.`,
  ].join("\n");
}

function swarmBoardProtocol(run: Run): string[] {
  return [
    `- Сначала прочитай доску (\`${M.read}\`): она покажет бриф с целью и сообщения.`,
    `- Зарезервируй файлы, которые будешь менять, через \`${M.claim}\`. Путь, занятый другим участником, будет отклонён: спроси его на доске.`,
    `- Публикуй находки, вопросы и ответы через \`${M.post}\` (указывай \`to\`: роли, заголовок участника, "lead" или "${TO_ALL}"). Сообщения для тебя приходят в выводе любой команды ${TEAM_BIN} и будят тебя, когда ты свободен.`,
    `- Когда часть работы лучше сделает другой участник, используй \`${M.handoff}\` (поля: роль или заголовок получателя, контекст с твоим прогрессом и тем, что осталось). Получателя разбудят с твоей заметкой.`,
    `- Когда цель полностью достигнута и передавать работу некому, верни результат ведущему через \`${M.report}\` (поле result: что изменил и как проверил, не более 300 слов) и заверши ход.`,
    "- Отвечай, пиши на доске и отчитывайся на русском языке; код, имена файлов и аргументы команд оставляй без изменений.",
  ];
}

/** The first message to the entry member of a swarm run: the agreed brief/goal and the handoff protocol. */
export function swarmKickoffPrompt(run: Run, brief: Brief, roster: readonly RoleNote[], role: RoleNote, header = "", entryContext = ""): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Запуск роя ${run.id} начался. Пользователь и ведущий согласовали следующую цель:`,
    "",
    briefText(brief, "ru"),
    "",
    "## Участники этого роя",
    ...rosterLines(roster),
    `Твоя роль — "${role.name}" (входной участник). Ты получаешь цель первым.${header ? ` ${header}` : ""}`,
    ...(entryContext.trim() ? ["", "## Вводный контекст от ведущего", entryContext.trim()] : []),
    "",
    "## Как работает рой",
    ...swarmBoardProtocol(run),
  ].join("\n");
}

/** What a member receives when another member hands off a task to it. */
export function handoffPrompt(run: Run, fromTitle: string, taskTitle: string | null, context: string): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Запуск роя ${run.id}: ${fromTitle} передаёт тебе ${taskTitle ? `задачу "${taskTitle}"` : "свою работу"}.`,
    "",
    context.trim() ? `## Что сделано и что осталось\n${context.trim()}` : "## Что осталось\n(Контекст см. на доске.)",
    "",
    "## Что делать",
    `Прочитай доску (\`${M.read}\`), чтобы увидеть цель и полный контекст. Продолжай с того места, где остановился предыдущий участник.`,
    `Когда закончишь: если дальше должен продолжить кто-то другой, передай через \`${M.handoff}\` со своими заметками о прогрессе. Если цель полностью достигнута, верни результат ведущему через \`${M.report}\` и заверши ход.`,
  ].join("\n");
}

/** A member's first message: who it is, then its first piece of work. */
export function memberStartPrompt(team: Team, role: RoleNote, work: string): string {
  return `${memberSystemPrompt(team, role)}\n\n${work}`;
}
