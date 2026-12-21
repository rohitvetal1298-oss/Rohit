import { PHONE_TOOL_DEFS, PHONE_TOOL_NAMES, executePhoneTool } from './phoneTools';
import {
  SHIZUKU_TOOL_DEFS,
  SHIZUKU_TOOL_NAMES,
  executeShizukuTool,
  shizukuLabel,
  shizukuToolsEnabled,
} from './shizukuTools';
import { API_TOOL_DEFS, executeApiTool } from './apiTools';
import { PDF_TOOL_DEFS, PDF_TOOL_NAMES, executePdfTool, pdfToolsEnabled } from './pdfTools';
import { STUDY_MODE_TOOL_DEFS, STUDY_MODE_NAMES, executeStudyModeTool, studyModeOn } from './studyMode';
import { Settings, Source } from '../types';
import { ExecuteResult, ToolDef } from '../api/openai';
import { findPdfs, readPage, webSearch, getWeather, calculate, getTime } from '../api/tools';
import { requestRenderedRead } from './reader';
import { AppState } from 'react-native';
import { isPrivateTelegramLink, readableUrl } from './links';
import { readClipboard, hasScheduler } from './native';
import { addNote, searchNotes, deleteNote, formatNotes } from './memory';
import {
  addSchedule,
  describe,
  formatWhen,
  humanIn,
  loadSchedules,
  nextRun,
  parseWhen,
  removeSchedule,
} from './schedules';
import { STUDIO_TOOL_DEFS, STUDIO_TOOL_NAMES, executeStudioTool, studioLabel, studioToolsEnabled } from './ytStudioTools';
import { titleFrom } from '../storage/store';
import { searchHistory } from './history';
import {
  AUTOMATION_TOOL_DEFS,
  automationLabel,
  automationToolsEnabled,
  executeAutomationTool,
} from './automationTools';
import {
  GMAIL_TOOL_NAMES,
  executeGmailTool,
  gmailLabel,
  gmailToolDefs,
  gmailToolsEnabled,
} from './gmailTools';
import {
  CALENDAR_TOOL_DEFS,
  CALENDAR_TOOL_NAMES,
  calendarLabel,
  calendarToolsEnabled,
  executeCalendarTool,
} from './calendarTools';
import { RESEARCH_DOWNLOAD_TOOL_DEFS, RESEARCH_DOWNLOAD_TOOL_NAMES, executeResearchDownloadTool } from './researchDownloadTools';
import { PLAYBOOK_TOOL_DEFS, PLAYBOOK_TOOL_NAMES, executePlaybookTool, playbookLabel, playbookToolsEnabled } from './playbookTools';
import { MISSION_TOOL_DEFS, MISSION_TOOL_NAMES, executeMissionTool, missionArgsFromWebAgent, missionLabel, missionToolsEnabled, shouldRouteViaMission } from './missionRuntime';
import { WEB_AGENT_TOOL_DEFS, WEB_AGENT_TOOL_NAMES, webAgentLabel, webAgentToolsEnabled, executeWebAgentTool } from './webAgentTools';
import {
  DRIVE_TOOL_DEFS,
  DRIVE_TOOL_NAMES,
  driveLabel,
  driveToolsEnabled,
  executeDriveTool,
} from './driveTools';
import {
  TASKS_TOOL_DEFS,
  TASKS_TOOL_NAMES,
  executeTasksTool,
  tasksLabel,
  tasksToolsEnabled,
} from './tasksTools';
import {
  KEEP_TOOL_DEFS,
  KEEP_TOOL_NAMES,
  executeKeepTool,
  keepLabel,
  keepToolsEnabled,
} from './keepTools';
import {
  NOTIFICATION_TOOL_DEFS,
  NOTIFICATION_TOOL_NAMES,
  executeNotificationTool,
  notificationLabel,
  notificationToolsEnabled,
} from './notificationsTools';
import {
  MAPS_TOOL_DEFS,
  MAPS_TOOL_NAMES,
  executeMapsTool,
  mapsLabel,
  mapsToolsEnabled,
} from './mapsTools';
import { YOUTUBE_TOOL_NAMES, executeYouTubeTool, youtubeLabel, youtubeToolsEnabled, youtubeToolDefs } from './youtubeTools';
import {
  DOCSUM_TOOL_DEFS,
  DOCSUM_TOOL_NAMES,
  docSumLabel,
  docSumToolsOn,
  executeDocSumTool,
} from './docsum/docSumTools';
import { STUDY_TOOL_DEFS, STUDY_TOOL_NAMES, executeStudyTool, studyLabel } from './studyTools';
import { REVISION_TOOL_DEFS, REVISION_TOOL_NAMES, executeRevisionTool, revisionLabel } from './revisionTools';
import {
  TELEGRAM_TOOL_NAMES,
  executeTelegramTool,
  telegramLabel,
  telegramToolDefs,
  telegramToolsEnabled,
} from './telegramTools';

/**
 * The tools the model is allowed to call, and what actually happens when it
 * does. Everything runs on the phone: DuckDuckGo for search, Open-Meteo for
 * weather (no key), a plain fetch for most pages, a hidden WebView for pages
 * that need JS, and pure-JS calculator and clock.
 */
export const TOOL_DEFS: ToolDef[] = [
  ...PHONE_TOOL_DEFS,
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the web for current information. Use this for anything recent, priced, versioned or factual that you are not certain about.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query, in the language of the answer.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_page',
      description:
        'Open one URL and return its readable text, in the background (works with the screen locked). Use after web_search when a snippet is not enough, when the user pastes a link, or for a link found in a Telegram message (public t.me post links are supported).',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Absolute http(s) URL to read.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_pdfs',
      description:
        'Find direct PDF links, in the background. Give `url` to list the PDFs linked on that page, or `query` to search the web for PDFs. To save one to Google Drive, pass its link to drive_save_from_url.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What the PDF is about, e.g. the exact title.' },
          url: { type: 'string', description: 'A page whose PDF links should be listed.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description:
        'Get the current weather for a city or place. Use for any question about today\'s weather, temperature, rain, wind or whether to carry an umbrella.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'A city name or place, e.g. “London”, “Tokyo”, “New York”.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculate',
      description:
        'Do arithmetic or a small math calculation. Use for anything with numbers: percentages, tips, unit conversions you can express as arithmetic, exponents, square roots. Do NOT use it for factual lookups — only for math.',
      parameters: {
        type: 'object',
        properties: {
          expression: { type: 'string', description: 'A math expression in plain notation, e.g. “15% of 340” is written as “340 * 0.15”, “square root of 144” as “sqrt(144)”, “2 to the power 10” as “2^10”.' },
        },
        required: ['expression'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_time',
      description:
        'Return the current time or date in a city, timezone or the device\'s local time. Use for “what time is it in Tokyo”, “is it morning in London yet”, “what is the date today”. Do not use for anything other than time/date.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'A city name, timezone or empty for the device\'s local time, e.g. “Tokyo”, “London”, “UTC”, or “” for local.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_clipboard',
      description:
        'Read the text the user last copied on this phone. Use when the user says “this”, “what I copied”, “the text on my clipboard”, or pastes nothing but asks about something they clearly copied. Never invent clipboard content — call this.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description:
        'Save a durable note to the user\'s on-device memory: preferences, names, IDs, plans, anything they say “remember that…” about. Memory survives restarts and is visible in Settings › Memory. Do not save secrets like passwords unless the user explicitly asks.',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'The fact to store, written as a standalone sentence, e.g. “प्रथम\'s home Wi-Fi SSID is JioFiber-5G”.',
          },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recall',
      description:
        'Search the user\'s saved memory (notes from earlier chats). Use for “what do you know about me”, “what is my …”, or before asking the user to repeat something. Call with an empty query to list the most recent notes.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to search for, e.g. “wifi”, “birthday”, “project”. Empty lists recent notes.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'forget',
      description:
        'Delete a saved memory. Only call when the user asks to forget something. If more than one note matches, do not delete: list the matches and ask which one.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words identifying the note to delete.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_schedule',
      description:
        'Create a recurring or one-off job that runs on its own and delivers the answer as a notification, even when the app is closed. Use this whenever the user asks for something to happen automatically or on a schedule: “tell me the weather every day at 8 am”, “remind me every Monday at 9pm to plan the week”, “check the news tomorrow at 7”. The prompt is what the model is asked each time — write it as a complete, self-contained request.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short notification title, e.g. “Morning weather”.' },
          prompt: {
            type: 'string',
            description: 'The full question to run each time, e.g. “Give me today\'s weather in Nagpur in 3 lines: temperature, rain chance, and what to wear.”',
          },
          when: {
            type: 'string',
            description:
              'When to run, in natural language or cron. Examples: “every day at 8 am”, “daily 07:30”, “every monday at 9pm”, “every 2 hours”, “tomorrow at 7pm”, “weekdays at 8:30”, “30 7 * * 1-5”. Convert relative words to these forms; the phone\'s clock resolves them.',
          },
        },
        required: ['title', 'prompt', 'when'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_schedules',
      description:
        'List the user\'s scheduled jobs with their next run time, and the result of the last run. Use for “what is scheduled”, “what reminders do I have”.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_schedule',
      description:
        'Cancel a scheduled job. Use when the user asks to stop or remove a recurring task. Match by title or by words from its prompt.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The job title, or words that identify it, e.g. “morning weather”.' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_chats',
      description:
        'Search every earlier conversation saved on this phone. Use when the user refers to something discussed before: “what did I say about…”, “the bike service thing”, “last week we talked about…”, “do you remember…”. Returns dated excerpts from past chats.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Words to look for, e.g. “bike service december”.',
          },
        },
        required: ['query'],
      },
    },
  },
];

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 40);
  }
};

export interface Executor {
  execute: (name: string, args: any) => Promise<ExecuteResult>;
  tools: ToolDef[];
  label: (name: string, args: any) => string;
}

/**
 * One executor per user turn: this is where the "max pages per answer" budget
 * lives, so the model cannot quietly read twenty pages and burn your tokens.
 */
export function makeExecutor(settings: Settings, opts: { lean?: boolean } = {}): Executor {
  let pagesLeft = Math.max(1, settings.maxPages);
  // Action Mode tools are only advertised when the user turned them on: a model
  // cannot call what it has not been given, and the permission (accessibility)
  // is a human decision made in Android Settings, not a toggle we can fake.
  const withAutomation = automationToolsEnabled(settings);
  // The model can only call what we advertise. Web tools are gated by the
  // two web toggles; weather / calculator / time are always available because
  // they are local and free.
  if (studyModeOn()) settings = { ...settings, webSearch: true };
  const baseTools = TOOL_DEFS.filter(t => {
    const name = t.function.name;
    if (name === 'web_search') return settings.webSearch;
    if (name === 'open_page') return settings.webRead;
    if (name === 'find_pdfs') return settings.webSearch && settings.webRead;
    if (name === 'get_weather') return settings.toolsWeather;
    if (name === 'calculate') return settings.toolsCalculator;
    if (name === 'get_time') return settings.toolsTime;
    if (name === 'read_clipboard') return settings.toolsClipboard;
    if (name === 'remember' || name === 'recall' || name === 'forget') return settings.toolsMemory;
    if (name === 'create_schedule' || name === 'list_schedules' || name === 'delete_schedule')
      return settings.toolsSchedules;
    if (name === 'search_chats') return settings.toolsChatHistory;
    return true;
  });
  const withGmail = gmailToolsEnabled(settings);
  const withCalendar = calendarToolsEnabled(settings);
  const withGmailTools = withGmail ? [...baseTools, ...gmailToolDefs(settings)] : baseTools;
  const withDrive = driveToolsEnabled(settings);
  const withCalTools = withCalendar ? [...withGmailTools, ...CALENDAR_TOOL_DEFS] : withGmailTools;
  const withTasks = tasksToolsEnabled(settings);
  const withDriveTools = withDrive ? [...withCalTools, ...DRIVE_TOOL_DEFS] : withCalTools;
  const withResearchTools = withDrive && settings.webSearch && settings.webRead
    ? [...withDriveTools, ...RESEARCH_DOWNLOAD_TOOL_DEFS]
    : withDriveTools;
  const withMaps = mapsToolsEnabled(settings);
  const withTasksTools = withTasks ? [...withResearchTools, ...TASKS_TOOL_DEFS] : withResearchTools;
  const withKeep = keepToolsEnabled(settings);
  const withKeepTools = withKeep ? [...withTasksTools, ...KEEP_TOOL_DEFS] : withTasksTools;
  const withNotifs = notificationToolsEnabled(settings);
  const withNotifTools = withNotifs ? [...withKeepTools, ...NOTIFICATION_TOOL_DEFS] : withKeepTools;
  const withTelegram = telegramToolsEnabled(settings);
  const withYouTube = youtubeToolsEnabled(settings);
  const withMapsTools = withMaps ? [...withNotifTools, ...MAPS_TOOL_DEFS] : withNotifTools;
  const withTools = withTelegram ? [...withMapsTools, ...telegramToolDefs(settings)] : withMapsTools;
  const withYouTubeTools = withYouTube ? [...withTools, ...youtubeToolDefs()] : withTools;
  const withDocSum = docSumToolsOn(settings);
  const withDocTools = withDocSum ? [...withYouTubeTools, ...DOCSUM_TOOL_DEFS] : withYouTubeTools;
  // Lean (Action Mode): study / revision / document-summary schemas are ~20 KB of
  // JSON that the model must read again on every one of up to 12 rounds, and
  // none of them helps drive the phone. They stay executable, just not advertised.
  const lean = !!opts.lean && withAutomation;
  const withStudyTools = lean && !studyModeOn()
    ? withYouTubeTools
    : [...withDocTools, ...STUDY_TOOL_DEFS, ...REVISION_TOOL_DEFS];
  const withMode = [
    ...withStudyTools,
    ...STUDY_MODE_TOOL_DEFS,
    ...API_TOOL_DEFS,
    ...(pdfToolsEnabled() ? PDF_TOOL_DEFS : []),
  ];
  const withShizuku = shizukuToolsEnabled();
  const withAutoTools = withAutomation ? [...withMode, ...AUTOMATION_TOOL_DEFS] : withMode;
  const withWebAgent = webAgentToolsEnabled(settings);
  const withShizukuTools = withShizuku ? [...withAutoTools, ...SHIZUKU_TOOL_DEFS] : withAutoTools;
  const withMission = withWebAgent && missionToolsEnabled(settings);
  const withWebTools = withWebAgent ? [...withShizukuTools, ...WEB_AGENT_TOOL_DEFS] : withShizukuTools;
  const withPlaybook = withAutomation && playbookToolsEnabled(settings);
  const withMissionTools = withMission ? [...withWebTools, ...MISSION_TOOL_DEFS] : withWebTools;
  const withStudio = studioToolsEnabled();
  const withPlaybookTools = withPlaybook ? [...withMissionTools, ...PLAYBOOK_TOOL_DEFS] : withMissionTools;
  const tools = withStudio ? [...withPlaybookTools, ...STUDIO_TOOL_DEFS] : withPlaybookTools;
  const automationNames = new Set(AUTOMATION_TOOL_DEFS.map(t => t.function.name));

  const label = (name: string, args: any) => {
    if (automationNames.has(name)) return automationLabel(name, args);
    if (SHIZUKU_TOOL_NAMES.has(name)) return shizukuLabel(name, args);
    if (GMAIL_TOOL_NAMES.has(name)) return gmailLabel(name, args);
    if (CALENDAR_TOOL_NAMES.has(name)) return calendarLabel(name, args);
    if (DRIVE_TOOL_NAMES.has(name)) return driveLabel(name, args);
    if (RESEARCH_DOWNLOAD_TOOL_NAMES.has(name)) return 'Researching websites and saving verified PDFs to Drive';
    if (PLAYBOOK_TOOL_NAMES.has(name)) return playbookLabel(name, args);
    if (MISSION_TOOL_NAMES.has(name)) return missionLabel(name, args);
    if (WEB_AGENT_TOOL_NAMES.has(name)) return webAgentLabel(args);
    if (TASKS_TOOL_NAMES.has(name)) return tasksLabel(name, args);
    if (KEEP_TOOL_NAMES.has(name)) return keepLabel(name, args);
    if (NOTIFICATION_TOOL_NAMES.has(name)) return notificationLabel(name, args);
    if (MAPS_TOOL_NAMES.has(name)) return mapsLabel(name, args);
    if (TELEGRAM_TOOL_NAMES.has(name)) return telegramLabel(name);
    if (YOUTUBE_TOOL_NAMES.has(name)) return youtubeLabel(name);
    if (DOCSUM_TOOL_NAMES.has(name)) return docSumLabel(name);
    if (STUDY_TOOL_NAMES.has(name)) return studyLabel(name);
    if (REVISION_TOOL_NAMES.has(name)) return revisionLabel(name);
    if (name === 'create_upsc_notes_pdf') return 'UPSC नोट्स PDF बना रहा हूँ';
    if (name === 'write_pdf_report') return 'लंबी PDF लिख रहा हूँ (सभी keys पर)';
    if (PDF_TOOL_NAMES.has(name)) return 'PDF बना रहा हूँ';
    if (STUDIO_TOOL_NAMES.has(name)) return studioLabel(name);
    if (name === 'web_search') return `Searching “${String(args?.query ?? '').slice(0, 40)}”`;
    if (name === 'open_page') return `Reading ${hostOf(String(args?.url ?? ''))}`;
    if (name === 'find_pdfs') return 'Finding PDFs';
    if (PHONE_TOOL_NAMES.has(name)) return 'Phone control';
    if (name === 'get_weather') return `Weather for “${String(args?.query ?? '').slice(0, 30)}”`;
    if (name === 'calculate') return `Calculating`;
    if (name === 'get_time') return `Checking time`;
    if (name === 'read_clipboard') return 'Reading clipboard';
    if (name === 'remember') return 'Saving to memory';
    if (name === 'recall') return 'Searching memory';
    if (name === 'forget') return 'Updating memory';
    if (name === 'create_schedule') return 'Scheduling';
    if (name === 'list_schedules') return 'Reading schedules';
    if (name === 'delete_schedule') return 'Cancelling schedule';
    if (name === 'search_chats') return 'Searching past chats';
    return name;
  };

  const execute = async (name: string, args: any): Promise<ExecuteResult> => {
    if (PDF_TOOL_NAMES.has(name)) return executePdfTool(args, settings, name);
    if (STUDIO_TOOL_NAMES.has(name)) {
      if (!withStudio) throw new Error('YouTube Studio needs the Android app');
      return executeStudioTool(name, args, settings);
    }

    if (SHIZUKU_TOOL_NAMES.has(name)) {
      if (!withShizuku) throw new Error('Shizuku tools are available only in the Android app');
      return executeShizukuTool(name, args, settings);
    }

    if (automationNames.has(name)) {
      if (!withAutomation) {
        throw new Error('Action Mode is off in प्रथम, so phone control is not available');
      }
      return executeAutomationTool(name, args);
    }

    if (GMAIL_TOOL_NAMES.has(name)) {
      if (!withGmail) throw new Error('Gmail is not connected or is switched off in प्रथम');
      return executeGmailTool(name, args, settings);
    }

    if (CALENDAR_TOOL_NAMES.has(name)) {
      if (!withCalendar) throw new Error('Calendar is not connected or is switched off in प्रथम');
      return executeCalendarTool(name, args, settings);
    }

    if (PLAYBOOK_TOOL_NAMES.has(name)) {
      if (!withPlaybook) throw new Error('Playbooks need Action Mode and the automation tools turned on');
      return executePlaybookTool(name, args, settings);
    }

    if (MISSION_TOOL_NAMES.has(name)) {
      if (!withMission) throw new Error('Missions need the web agent (Web Reading on, a Gemini key, the Android app)');
      return executeMissionTool(name, args, settings);
    }

    if (WEB_AGENT_TOOL_NAMES.has(name)) {
      if (!withWebAgent) throw new Error('The web agent needs Web Reading on, a Gemini key, and the Android app');
      // Module 2: the everyday web task runs through the DAG mission (recon, checkpoints, cancel, file routing) when it can.
      if (name === 'autonomous_web_task' && withMission && shouldRouteViaMission(args)) return executeMissionTool('run_mission', missionArgsFromWebAgent(args), settings);
      return executeWebAgentTool(args, settings, undefined, undefined, name);
    }

    if (RESEARCH_DOWNLOAD_TOOL_NAMES.has(name)) {
      if (!withDrive || !settings.webSearch || !settings.webRead)
        throw new Error('Enable Web Search, Web Reading, and connect Google Drive first.');
      return executeResearchDownloadTool(args);
    }

    if (DRIVE_TOOL_NAMES.has(name)) {
      if (!withDrive) throw new Error('Drive is not connected or is switched off in प्रथम');
      return executeDriveTool(name, args, settings);
    }

    if (TASKS_TOOL_NAMES.has(name)) {
      if (!withTasks) throw new Error('Tasks is not connected or is switched off in प्रथम');
      return executeTasksTool(name, args, settings);
    }

    if (KEEP_TOOL_NAMES.has(name)) {
      if (!withKeep) throw new Error('Keep is not connected or is switched off in प्रथम');
      return executeKeepTool(name, args, settings);
    }

    if (NOTIFICATION_TOOL_NAMES.has(name)) {
      if (!withNotifs) throw new Error('Notification access is not granted or is switched off in प्रथम');
      return executeNotificationTool(name, args, settings);
    }

    if (MAPS_TOOL_NAMES.has(name)) {
      if (!withMaps) throw new Error('Maps is not set up or is switched off in प्रथम');
      return executeMapsTool(name, args, settings);
    }

    if (TELEGRAM_TOOL_NAMES.has(name)) {
      if (!withTelegram) throw new Error('Telegram is not set up or is switched off in प्रथम');
      return executeTelegramTool(name, args, settings);
    }

    if (YOUTUBE_TOOL_NAMES.has(name)) {
      if (!withYouTube) throw new Error('YouTube is not connected or is switched off in प्रथम');
      return executeYouTubeTool(name, args, settings);
    }

    if (DOCSUM_TOOL_NAMES.has(name)) {
      if (!withDocSum) throw new Error('Document summary needs a Gemini endpoint with an API key');
      return executeDocSumTool(name, args, settings);
    }

    if (PHONE_TOOL_NAMES.has(name)) return executePhoneTool(name, args);
    if (name === 'use_api') return executeApiTool(args);
    if (STUDY_MODE_NAMES.has(name)) return executeStudyModeTool(name, args, settings);
    if (STUDY_TOOL_NAMES.has(name)) return executeStudyTool(name, args);
    if (REVISION_TOOL_NAMES.has(name)) return executeRevisionTool(name, args, settings);

    if (name === 'web_search') {
      const query = String(args?.query ?? '').trim();
      if (!query) throw new Error('empty query');

      const results = await webSearch(query, 6);
      if (!results.length) throw new Error('no results');

      const sources: Source[] = results.slice(0, 4).map(r => ({ title: r.title, url: r.url }));
      const content = results
        .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`)
        .join('\n');
      return { content: `Search results for "${query}":\n${content}`, sources };
    }

    if (name === 'open_page') {
      const url = String(args?.url ?? '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('not a URL');
      if (pagesLeft <= 0) throw new Error('page budget for this answer is used up');
      pagesLeft--;

      if (isPrivateTelegramLink(url)) {
        throw new Error(
          'This is a private Telegram link (t.me/c/…, invite or +link). It cannot be fetched without the user\'s account. ' +
            'Use telegram_read on the chat that holds the message instead.',
        );
      }

      // Public t.me post links are a JS shell; /s/ is the plain-HTML copy.
      const target = readableUrl(url);

      // The hidden WebView only renders while the app is on screen. With the
      // screen locked or the app in the background it never finishes loading,
      // so skip it and use the plain HTTP path, which keeps working there.
      const screenOn = AppState.currentState === 'active';

      if (screenOn && settings.readerMode === 'browser') {
        try {
          const text = await requestRenderedRead(target);
          return { content: `Text of ${url}:\n${text}` };
        } catch {
          /* fall through to fetch */
        }
      }

      let text: string;
      try {
        text = await readPage(target, 8000);
      } catch (e: any) {
        if (!screenOn) {
          throw new Error(
            `Could not read ${hostOf(url)} while the screen is off (${e?.message ?? 'failed'}). ` +
              'If the page needs JavaScript, tell the user to unlock the phone and ask again.',
          );
        }
        // fast path failed (JS-only page) and the screen is on: try the hidden browser once
        text = await requestRenderedRead(target);
      }
      return { content: `Text of ${url}:\n${text}` };
    }

    if (name === 'find_pdfs') {
      const url = String(args?.url ?? '').trim();
      const query = String(args?.query ?? '').trim();
      if (url && !/^https?:\/\//i.test(url)) throw new Error('not a URL');
      if (!url && !query) throw new Error('give a query or a page url');
      const links = await findPdfs(url ? { url } : { query });
      if (!links.length) throw new Error('no PDF links found (the page may need JavaScript or a login)');
      return {
        content: links.map((l, i) => `${i + 1}. ${l.title}\n   ${l.url}`).join('\n'),
        sources: links.slice(0, 4),
      };
    }

    if (name === 'get_weather') {
      const query = String(args?.query ?? '').trim();
      if (!query) throw new Error('weather needs a place name');
      const w = await getWeather(query);
      return {
        content: `Weather in ${w.city}: ${w.tempC}°C (feels like ${w.feelsLike}°C), ${w.condition}, wind ${w.windKmh} km/h, humidity ${w.humidity}%.`,
      };
    }

    if (name === 'calculate') {
      const expr = String(args?.expression ?? '').trim();
      if (!expr) throw new Error('calculation needs an expression');
      let result: number;
      try {
        result = calculate(expr);
      } catch (e: any) {
        throw new Error(`Calculation error: ${e?.message ?? 'invalid expression'}`);
      }
      const rounded = Number.isInteger(result) ? result : parseFloat(result.toFixed(6));
      return { content: `${expr} = ${rounded}` };
    }

    if (name === 'get_time') {
      const query = String(args?.query ?? '').trim();
      return { content: getTime(query) };
    }

    if (name === 'read_clipboard') {
      const text = (await readClipboard()).trim();
      if (!text) return { content: 'The clipboard is empty.' };
      return { content: `Text on the clipboard:\n${text.slice(0, 8000)}` };
    }

    if (name === 'remember') {
      const text = String(args?.text ?? '').trim();
      if (!text) throw new Error('nothing to remember');
      const note = await addNote(text);
      return { content: `Saved to memory: ${note.text}` };
    }

    if (name === 'recall') {
      const query = String(args?.query ?? '').trim();
      const notes = await searchNotes(query, 10);
      if (!notes.length) {
        return {
          content: query
            ? `No saved memory matched “${query}”.`
            : 'The memory is empty — nothing has been saved yet.',
        };
      }
      return {
        content: `${query ? `Memory matching “${query}”` : 'Recent memory'}:\n${formatNotes(notes)}`,
      };
    }

    if (name === 'forget') {
      const query = String(args?.query ?? '').trim();
      if (!query) throw new Error('say what should be forgotten');
      const hits = await searchNotes(query, 20);
      if (!hits.length) return { content: `Nothing in memory matched “${query}”.` };
      if (hits.length > 1) {
        return {
          content:
            `More than one note matches, so nothing was deleted. Ask the user which one:\n` +
            formatNotes(hits),
        };
      }
      await deleteNote(hits[0].id);
      return { content: `Forgotten: ${hits[0].text}` };
    }

    if (name === 'create_schedule') {
      const title = String(args?.title ?? '').trim();
      const prompt = String(args?.prompt ?? '').trim();
      const when = String(args?.when ?? '').trim();
      if (!prompt) throw new Error('a schedule needs a prompt to run');
      if (!when) throw new Error('a schedule needs a time, e.g. “every day at 8 am”');

      const parsed = parseWhen(when);
      if (!parsed.ok) throw new Error(parsed.error ?? 'could not read that time');

      const schedule = await addSchedule({
        title: title || titleFrom(prompt),
        prompt,
        when,
        parsed,
      });
      const next = nextRun(schedule);
      const whenText = describe(schedule);
      const nextText =
        next !== null
          ? `${formatWhen(next)} (${humanIn(next - Date.now())})`
          : 'never — check the trigger';
      const bridge = hasScheduler
        ? 'It runs even when प्रथम is closed; the answer arrives as a notification.'
        : 'Note: alarm scheduling is not available in this build, so it will only run when प्रथम opens.';
      return {
        content:
          `Scheduled “${schedule.title}” — ${whenText}. Next run: ${nextText}. ` + bridge,
      };
    }

    if (name === 'list_schedules') {
      const list = await loadSchedules();
      if (!list.length) return { content: 'No scheduled jobs. Nothing is queued to run.' };
      const lines = list.map((s, i) => {
        const next = nextRun(s);
        const state = s.enabled ? (next ? `next ${formatWhen(next)}` : 'no next run') : 'paused';
        const last = s.lastRun
          ? ` · last ${formatWhen(s.lastRun)}${s.lastError ? ` (failed: ${s.lastError.slice(0, 80)})` : ''}`
          : '';
        return `${i + 1}. ${s.title} — ${describe(s)} · ${state}${last}`;
      });
      return { content: `Scheduled jobs:\n${lines.join('\n')}` };
    }

    if (name === 'delete_schedule') {
      const query = String(args?.title ?? '').trim().toLowerCase();
      if (!query) throw new Error('say which schedule to cancel');
      const list = await loadSchedules();
      const hits = list.filter(
        s =>
          s.id.toLowerCase() === query ||
          s.title.toLowerCase().includes(query) ||
          s.prompt.toLowerCase().includes(query),
      );
      if (!hits.length) return { content: `No schedule matched “${query}”.` };
      if (hits.length > 1) {
        return {
          content:
            'Several schedules match, so nothing was cancelled. Ask the user which one:\n' +
            hits.map((s, i) => `${i + 1}. ${s.title} — ${describe(s)}`).join('\n'),
        };
      }
      await removeSchedule(hits[0].id);
      return { content: `Cancelled “${hits[0].title}” (${describe(hits[0])}).` };
    }

    if (name === 'search_chats') {
      const query = String(args?.query ?? '').trim();
      if (!query) throw new Error('say what to look for in past chats');
      const hits = await searchHistory(query, { limit: 6, maxPerChat: 2 });
      if (!hits.length) {
        return { content: `No earlier conversation matched “${query}”.` };
      }
      return {
        content:
          `Earlier conversations matching “${query}”:\n` +
          hits
            .map(
              h =>
                `- ${new Date(h.date).toLocaleDateString()} · ${h.title} · ${h.role}: ` +
                h.text.replace(/\s+/g, ' ').slice(0, 400),
            )
            .join('\n'),
      };
    }

    throw new Error(`unknown tool ${name}`);
  }

  return { execute, tools, label };
}
