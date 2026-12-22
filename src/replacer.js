/*
 * Javascript code that performs symbol replacement. insert_symbols.py adds 
 * this script to each Anki editor's WebView after setting the symbol list.
 * 
 * This version is compatible with Anki versions 2.1.41 and newer (including
 * Anki 26+ SvelteKit NewEditor).
 */

var insert_symbols = new function () {

    const KEY_SPACE = 32;
    const KEY_ENTER = 13;

    var matchList = undefined;
    var shouldCheckOnKeyup = false;

    this.setMatchList = function (str) {
        matchList = JSON.parse(str);
    }

    // DOM / Shadow DOM Helpers:
    //----------------------------------

    function getDeepActiveElement() {
        var el = document.activeElement;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) {
            el = el.shadowRoot.activeElement;
        }
        return el;
    }

    function getEventTargetNode(evt) {
        if (evt && typeof evt.composedPath === "function") {
            var path = evt.composedPath();
            if (path && path.length > 0) {
                return path[0];
            }
        }
        return evt ? evt.target : null;
    }

    function isInEditableField(evt) {
        var cur = getEventTargetNode(evt);
        while (cur) {
            if (cur.nodeType === 1) {
                if (cur.classList && cur.classList.contains("CodeMirror")) {
                    return false;
                }
                if (
                    cur.tagName === "ANKI-EDITABLE" ||
                    cur.isContentEditable ||
                    (typeof cur.getAttribute === "function" && cur.getAttribute("contenteditable") === "true")
                ) {
                    return true;
                }
            }
            if (cur.parentNode) {
                cur = cur.parentNode;
            } else if (cur.host) {
                cur = cur.host;
            } else {
                cur = null;
            }
        }
        return false;
    }

    function getEventRoot(evt) {
        var target = getEventTargetNode(evt);
        if (target && typeof target.getRootNode === "function") {
            return target.getRootNode();
        }
        var active = getDeepActiveElement();
        if (active && typeof active.getRootNode === "function") {
            return active.getRootNode();
        }
        return document;
    }

    function isWhitespaceEvent(evt) {
        return (
            evt.which === KEY_SPACE ||
            evt.which === KEY_ENTER ||
            evt.key === " " ||
            evt.key === "Enter"
        );
    }

    // Keypress Handling:
    //----------------------------------

    /**
     * During a long press, keydown events are fired repeatedly but keyup is 
     * not fired till the end. Thus, checkForReplacement() should be called 
     * here to make symbol replacement be responsive.
     * 
     * However, the newly entered character does not appear in 
     * focusNode.textContent until later. The new character is accessible via
     * the event object, but the WebView in Anki 2.0 doesn't support evt.key or 
     * evt.code, so figuring out char mappings is complicated for many keys.
     * 
     * Thus, the compromise is to call checkForReplacement() after whitespace
     * during keydown since those char mappings are relatively constant, but
     * defer to keyup for everything else. It works for the most part.
     */
    this.onKeyDown = function (evt) {
        // Disable CTRL / Meta / Alt commands from triggering replacement:
        if (evt.ctrlKey || evt.metaKey || evt.altKey) {
            return;
        }
        if (!isInEditableField(evt)) {
            return;
        }

        if (isWhitespaceEvent(evt)) {
            checkForReplacement(getEventRoot(evt), true);
        } else {
            shouldCheckOnKeyup = true;
        }
    }

    this.onKeyUp = function (evt) {
        if (shouldCheckOnKeyup) {
            shouldCheckOnKeyup = false;
            if (!isInEditableField(evt)) {
                return;
            }
            checkForReplacement(getEventRoot(evt), false);
        }
    }

    /**
     * Attach idempotent document-level capture listeners so keystrokes are
     * handled across Light DOM (Anki 26+ NewEditor), Shadow DOM (2.1.50-25.x),
     * dynamically expanded fields, note switches, and Reviewer editable fields.
     */
    if (!window._insSymDocListenersAttached) {
        window._insSymDocListenersAttached = true;
        document.addEventListener("keydown", function (evt) {
            if (window.insert_symbols && typeof window.insert_symbols.onKeyDown === "function") {
                window.insert_symbols.onKeyDown(evt);
            }
        }, true);
        document.addEventListener("keyup", function (evt) {
            if (window.insert_symbols && typeof window.insert_symbols.onKeyUp === "function") {
                window.insert_symbols.onKeyUp(evt);
            }
        }, true);
    }

    /**
     * Kept for backwards compatibility with insert_symbols.py reviewer hook.
     * Document-level capture listeners already cover [contenteditable] fields.
     */
    this.setupReviewerKeyEvents = function () {
    }

    // Pattern Matching:
    //----------------------------------

    /**
     * Checks whether the current text should be replaced by a symbol from the 
     * symbol list. For simplicity, this function only looks at text within the 
     * current Node.
     */
    function checkForReplacement(root, isWhitespacePressed) {
        var sel = (root && typeof root.getSelection === "function")
            ? root.getSelection()
            : null;
        if (!sel || sel.rangeCount === 0) {
            sel = window.getSelection();
        }
        if (sel && sel.isCollapsed && sel.focusNode) {
            var text = sel.focusNode.textContent;
            var cursorPos = sel.focusOffset;
            //debugDiv(sel.focusNode.textContent);

            var result = matchesKeyword(text, cursorPos, isWhitespacePressed);
            if (result.val !== null) {
                performReplacement(sel.focusNode, cursorPos - result.keylen,
                    cursorPos, result.val, result.html);
            }
        }
    }

    /**
     * Checks whether the substring of TEXT up to END_INDEX matches any keys
     * from the match list. For non-special characters (ie. not colon-delimited
     * and not certain arrows), matching should only occur if both: 
     * - when a whitespace key (space or enter) was pressed.
     * - when the character before the match is a whitespace.
     * See the README for more information.
     *
     * @param text A string containing the substring to check.
     * @param endIndex The length of the substring.
     * @return An object where VAL is value of the matched key-value pair 
     *   (or null if no match), KEYLEN is the length of the key in the 
     *   matched key-value pair, and HTML is whether the value should be 
     *   treated as raw HTML.
     */
    function matchesKeyword(text, endIndex, isWhitespacePressed) {
        if (!matchList || !text) {
            return { "val": null, "keylen": 0, "html": false };
        }
        for (var i = 0; i < matchList.length; i++) {
            var triggerOnSpace = (matchList[i].f == 0);

            // Skip entries that trigger only when whitespace is inputted:
            if (triggerOnSpace && !isWhitespacePressed) {
                continue;
            }

            var key = matchList[i].key;
            var startIndex = endIndex - key.length;

            // Check if there is a match:
            if (text.substring(startIndex, endIndex) === key) {

                // If indicated, check if char before match is whitespace:
                if (triggerOnSpace && startIndex > 0
                    && !/\s/.test(text[startIndex - 1])) {
                    continue;
                }

                return {
                    "val": matchList[i].val,
                    "keylen": key.length,
                    "html": (matchList[i].f == 2)
                };
            }
        }

        return { "val": null, "keylen": 0, "html": false };
    }

    /**
     * Replaces the text in the given node with new text. Assumes that the node
     * is of type TEXT_NODE.
     * 
     * @param node The node to perform replacement on.
     * @param rangeStart The start index of the range.
     * @param rangeEnd The end index of the range (should be 1 + the index of 
     *   the last character to be deleted). 
     * @param newText Replacement text.
     */
    function performReplacement(node, rangeStart, rangeEnd, newText, isHTML) {
        // Delete key:
        for (var i = rangeStart; i < rangeEnd; i++) {
            document.execCommand("delete", false, null);
        }

        // Insert new symbol:
        var command = isHTML ? "insertHTML" : "insertText";
        document.execCommand(command, false, newText);
    }
}
