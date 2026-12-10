# GongJuBao Companion

GongJuBao colours its comparison views with your colour theme and the syntax grammars of your
installed extensions, and draws its Changes page with your file icon theme. In a remote session (WSL,
SSH, a Dev Container) GongJuBao runs in the remote, while the themes and the grammars are installed
on this computer, where GongJuBao cannot read them. This extension runs on this computer and answers
GongJuBao's six questions:

- the active theme's colour rules,
- the grammars the installed extensions contribute,
- one grammar's file, by its scope name,
- the active file icon theme's file and folder associations and its fonts,
- the icons of that theme GongJuBao names, at most 500 at a time,
- the signature key files you name in this extension's two settings.

It does nothing on its own: it has no commands of its own, two settings and no view, and in a local
window it is never even started.

## Install

Install GongJuBao in the remote and this extension on this computer.

1. From the Marketplace: in a remote window without the companion, GongJuBao shows a notice; select
   **Install**. Or search for `wireless-cable.gongjubao-companion` in the Extensions view. VS Code installs
   it on this computer, because the companion is a UI extension.
2. From GitHub, for an editor that does not use the Marketplace: download `gongjubao-companion-<version>.vsix`
   from the [releases](https://github.com/wireless-cable/gongjubao/releases/latest) and, in a WSL window,
   install it from a Windows terminal: `code --install-extension gongjubao-companion-<version>.vsix`.

## What it reads and what it does not

It reads only files inside the folders of installed extensions (theme files, grammar files and icon
theme fonts at most 4 MiB each, icon images at most 512 KiB), and only the one a question names. It never takes a path from the question, reads
nothing from your workspace, writes nothing, and makes no network connection. It ships no theme or
grammar of its own: the colours are those of the extensions you installed.

The one exception is signature keys. In a remote window GongJuBao checks signed commits against
keys on the remote machine; to use keys on this computer, name them in this extension's own settings:

- `gongjubaoCompanion.allowedSignersFile`: an SSH allowed-signers file;
- `gongjubaoCompanion.gpgKeyFiles`: GPG public key files, at most 16.

Both are user settings of this computer only (scope `application`, not synced), so neither the remote
machine nor a repository (a `devcontainer.json`, the remote's settings) can set them. This extension
never reads a path from GongJuBao's own settings. Each path is absolute (`~` is your home here), never
a UNC path, and is read only when it is a regular file of at most 1 MiB that holds key content:
allowed-signers lines with a key on every line that is not blank or a comment, or GPG public key data
whose every packet is a public one (a secret key packet anywhere, or text around the armour, refuses the
file). A UTF-8 byte order mark is dropped; a UTF-16 file is not sent. Only the value you set counts,
not a default that another extension gives.
The question carries no path. GongJuBao checks the answer again and uses it only as keys.

Every key in such a file is trusted; a `cert-authority` line trusts every certificate that CA signs; and
git does not match the principal against the committer.
