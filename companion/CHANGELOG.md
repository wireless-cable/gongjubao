# Changelog

## [1.2.2]

- Its own icon: a laptop that carries the GongJuBao bag.
- The README names the Marketplace as the first way to install; no code change.

## [1.2.1]

- Published as `wireless-cable.gongjubao-companion`; no other change.

## [1.2.0]

- Answers one more question, still protocol 1: the signature key files named in two new settings of its
  own, `gongjubaoCompanion.allowedSignersFile` (an SSH allowed-signers file) and
  `gongjubaoCompanion.gpgKeyFiles` (GPG public key files), so GongJuBao in WSL, a container or
  over SSH can check signed commits against keys on this computer (`gongjubaoCompanion.signatureKeys`,
  ). Both settings are user settings of this computer only (scope `application`, not synced): a
  remote machine or a repository cannot set them, and the question takes no path. Each file is read only
  when it is an absolute, non-UNC path to a regular file of at most 1 MiB that holds key content (for GPG,
  public packets only), at most 16 key files. Only the value the user set counts, not a default.

## [1.1.0]

- Answers two more questions, still protocol 1: the active file icon theme's associations and fonts
  (`gongjubaoCompanion.iconTheme`) and the icons GongJuBao names (`gongjubaoCompanion.icons`), so its
  Changes page shows your file icon theme in a remote session.

## [1.0.0]

- First version: answers GongJuBao's three questions (the active theme, the installed grammars, one
  grammar's file) on the local side of a remote session, protocol 1.
