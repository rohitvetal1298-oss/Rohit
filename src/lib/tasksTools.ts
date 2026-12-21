import { skipApproval } from './approvals';
import { Alert, AppState } from 'react-native';
import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import {
  createTask,
  createTaskList,
  deleteTask,
  getTask,
  listTaskLists,
  listTasks,
  tasksLooksConnected,
  updateTask,
} from './tasks';
import { fenceTasks, summarizeTask } from './tasksCore';

/**
 * Google Tasks tools. Advertised only when switched on AND signed in.
 * Deleting always shows a native confirmation the model cannot answer
 * (Tasks has no trash, so a delete is final).
 */

const LIST_ID = { type: 'string', description: 'Task list id from tasks_list_lists. Default: the main list.' };

export const TASKS_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'tasks_list_lists',
      description: 'List the user\'s Google Tasks lists (ids and names).',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tasks_list',
      description: 'List tasks in a list (open ones by default). Returns id, title, due date, notes. Use before changing, completing or deleting.',
      parameters: {
        type: 'object',
        properties: {
          list_id: LIST_ID,
          show_completed: { type: 'boolean', description: 'Include finished tasks. Default false.' },
          max_results: { type: 'integer', description: '1–100. Default 30.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tasks_create',
      description: 'Add a task (to-do) to Google Tasks. Use when the user says add a task / remind me to / to-do.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Task title.' },
          notes: { type: 'string', description: 'Details. Optional.' },
          due: { type: 'string', description: 'Due date YYYY-MM-DD. Optional (Tasks keeps the date only, not the time).' },
          list_id: LIST_ID,
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tasks_update',
      description: 'Change a task: rename, edit notes, set due date (empty string clears it), or mark done / reopen. Only the fields you pass change.',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: 'Task id from tasks_list.' },
          title: { type: 'string', description: 'New title. Optional.' },
          notes: { type: 'string', description: 'New notes. Optional.' },
          due: { type: 'string', description: 'New due date YYYY-MM-DD, or empty to clear. Optional.' },
          done: { type: 'boolean', description: 'true = mark completed, false = reopen. Optional.' },
          list_id: LIST_ID,
        },
        required: ['task_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tasks_delete',
      description: 'Delete a task for good. The user must tap Delete on a confirmation; if they decline nothing is deleted. Prefer tasks_update with done=true when the user just finished it.',
      parameters: {
        type: 'object',
        properties: { task_id: { type: 'string', description: 'Task id.' }, list_id: LIST_ID },
        required: ['task_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tasks_create_list',
      description: 'Create a new Google Tasks list.',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string', description: 'List name.' } },
        required: ['title'],
      },
    },
  },
];

export const TASKS_TOOL_NAMES = new Set(TASKS_TOOL_DEFS.map(t => t.function.name));
export const tasksToolsEnabled = (s: Settings) => !!s.toolsTasks && tasksLooksConnected();

export function tasksLabel(name: string, args: any): string {
  if (name === 'tasks_list_lists') return 'Listing task lists';
  if (name === 'tasks_list') return 'Checking tasks';
  if (name === 'tasks_create') return `Adding task “${String(args?.title ?? '').slice(0, 30)}”`;
  if (name === 'tasks_update') return args?.done === true ? 'Completing task' : 'Updating task';
  if (name === 'tasks_delete') return 'Waiting to delete task';
  if (name === 'tasks_create_list') return 'Creating task list';
  return name;
}

const askToDelete = (text: string): Promise<boolean> =>
  new Promise(resolve =>
    Alert.alert(
      'Delete this task?',
      `${text}\n\nThis cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Delete', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );

export async function executeTasksTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (!settings.toolsTasks) throw new Error('Tasks access is switched off in प्रथम settings');

  if (name === 'tasks_list_lists') return { content: fenceTasks(await listTaskLists()) };

  if (name === 'tasks_list') {
    const text = await listTasks({
      list_id: args?.list_id,
      show_completed: !!args?.show_completed,
      max: Number.isFinite(Number(args?.max_results)) ? Number(args.max_results) : undefined,
    });
    return { content: fenceTasks(text) };
  }

  if (name === 'tasks_create') {
    const t = await createTask({ title: args?.title, notes: args?.notes, due: args?.due, list_id: args?.list_id });
    return { content: `Task added: ${summarizeTask(t)}` };
  }

  if (name === 'tasks_update') {
    const id = String(args?.task_id ?? '').trim();
    if (!id) throw new Error('say which task to change (task_id)');
    const t = await updateTask(id, {
      title: args?.title,
      notes: args?.notes,
      due: args?.due,
      done: typeof args?.done === 'boolean' ? args.done : undefined,
      list_id: args?.list_id,
    });
    return { content: `Task updated: ${summarizeTask(t)}` };
  }

  if (name === 'tasks_delete') {
    const id = String(args?.task_id ?? '').trim();
    if (!id) throw new Error('say which task to delete (task_id)');
    const t = await getTask(id, args?.list_id);
    const skip = skipApproval(summarizeTask(t));
    if (!skip && AppState.currentState !== 'active') {
      throw new Error('The user is not looking at the app, so they cannot approve deleting. Do not delete.');
    }
    if (!skip && !(await askToDelete(summarizeTask(t)))) {
      return { content: 'The user declined, so the task was NOT deleted. Do not retry.' };
    }
    await deleteTask(id, args?.list_id);
    return { content: `Task deleted: ${t.title ?? id}.` };
  }

  if (name === 'tasks_create_list') {
    const title = String(args?.title ?? '').trim();
    if (!title) throw new Error('a list needs a title');
    return { content: `Task list created: ${await createTaskList(title)}` };
  }

  throw new Error(`unknown Tasks tool ${name}`);
}
