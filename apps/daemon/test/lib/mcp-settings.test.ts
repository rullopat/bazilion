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
    // The editing tools of common servers: a read word before `replace` makes it no less one.
    'search_and_replace',
    'find_and_replace',
    'findAndReplace',
    'search_replace',
    // Two names joined by `and`: either one that sends or changes something says so.
    'find_and_click',
    'get_and_run',
    'show_and_apply',
    'query_and_execute',
    // Runs code in the page, carries data out in an address, accepts a prompt.
    'browser_evaluate',
    'evaluate_script',
    'browser_navigate',
    'navigate_page',
    'browser_handle_dialog',
    'finalize_invoice',
    'fork_repository',
    'star_repository',
    'transition_issue',
    'trade',
    'swap_tokens',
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
    'get_tweet',
    'get_deploy',
    'get_refund',
    'get_trade',
    'list_trades',
    'get_transition',
    'get_star_count',
    'get_user_handle',
    'get_checkout_session',
    'get_purchase',
    'get_fork',
    'get_comment_and_reactions',
    'list_orders_and_refunds',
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
