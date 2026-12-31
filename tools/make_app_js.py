"""Generates web/app.js (Android UI) from the extension's sidepanel.js so both stay in sync."""
import re
import sys
SRC = sys.argv[1] if len(sys.argv) > 1 else "../kashmoni-ai/extension/sidepanel.js"
s = open(SRC).read()
def rep(old, new):
    global s
    assert old in s, "NOT FOUND: " + old[:90]
    s = s.replace(old, new, 1)

start = s.index('import { renderMarkdown'); end = s.index('const $ = (id)')
s = s[:start] + '''// Kash Moni AI (Android) - app UI. GENERATED from the extension's sidepanel.js by tools/make_app_js.py
import { renderMarkdown, escapeHtml } from "./shared/markdown.js";
import { runAgent, fixDangling } from "./shared/agent.js";
import { androidToolList, androidToolList } from "./tools-android.js";
import { uploadToWorkspace } from "./shared/tools.js";
import { native } from "./native.js";
