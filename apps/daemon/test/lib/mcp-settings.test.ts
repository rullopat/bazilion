import { expect, test } from 'vitest'
import { looksOutward, toolAsks } from '../../src/lib/mcp/settings.ts'

test('a tool asks first by default when its name says it sends or changes something', () => {
  for (const name of [
    'send-mail',
    'send-draft-message',
    'conversations_add_message',
    'createEvent',
    'update-page-markdown',
    'delete_file',
    'reply-to-message',
    'API-patch-page',
    'API-post-page',
    'modify_sheet_values',
    'manage_event',
    'insert_doc_elements',
    'upsertRecord',
    'rename_file',
    'mark_as_read',
  ])
    expect(looksOutward(name), name).toBe(true)
  for (const name of [
    'list-mail-messages',
    'search_gmail_messages',
    'get-settings',
    'read_page',
    'API-post-search',
    'API-post-database-query',
  ])
    expect(looksOutward(name), name).toBe(false)
})

test('verbs that run, pay for, close or click ask first; the same words as names do not', () => {
  for (const name of [
    // GitHub-style
    'push_files',
    'close_issue',
    'comment_on_issue',
    'create_or_update_file',
    'github_close_issue',
    'commit_changes',
    // Supabase-style
    'execute_sql',
    'apply_migration',
    'drop_table',
    'run_query',
    // Playwright MCP-style
    'browser_click',
    'browser_type',
    'browser_fill_form',
    'browser_press_key',
    // Others
    'deploy_to_vercel',
    'run_command',
    'submit_form',
    'pay_invoice',
    'place_order',
    'purchase',
    'buyTicket',
    'book_meeting',
    'create_charge',
    'refund_payment',
    'approve_request',
    'terminate_instance',
    'stop_instance',
    'restart_service',
    'kill_process',
    'revoke_token',
    'tweet',
    'follow_user',
    'like_post',
    'trigger_workflow',
    'exec',
  ])
    expect(looksOutward(name), name).toBe(true)
  for (const name of [
    'get_type',
    'list_types',
    'type_list',
    'search_like',
    'list_orders',
    'list_order_items',
    'order_get',
    'get_run',
    'get_workflow_run_logs',
    'list_runs',
    'get_commit',
    'list_commits',
    'get_comment',
    'get_close_price',
    'get_push_subscription',
    'describe_type',
    'get_book',
    'search_books',
    'get_followers',
    'get_pay_period',
    'get_execution',
    'resolve-library-id',
  ])
    expect(looksOutward(name), name).toBe(false)
})

test('the operator’s choices override the default for those tools only', () => {
  const choices = { 'list-mail-messages': true, 'send-mail': false }
  expect(toolAsks(choices, 'list-mail-messages')).toBe(true)
  expect(toolAsks(choices, 'send-mail')).toBe(false)
  // A tool without a choice, one the server added later too, follows the default.
  expect(toolAsks(choices, 'send-draft')).toBe(true)
  expect(toolAsks(choices, 'get-settings')).toBe(false)
})
