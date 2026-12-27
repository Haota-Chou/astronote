"use strict";

const { WriteApprovalModal } = require("../modal/approval.js");

const reviewApprovalMethods = {
  requestWriteConfirmation(workspacePath, relPath, content, runCtx, cli = false, before = "") {
    return new Promise((resolve) => {
      const preview = content;
      const modal = new WriteApprovalModal(this.app, {
        before,
        cli,
        workspacePath,
        relPath,
        contentPreview: preview,
        onResolve: (approved) => {
          if (runCtx) runCtx.approvalModal = null;
          resolve(Boolean(approved));
        }
      });
      if (runCtx) runCtx.approvalModal = modal;
      modal.open();
    });
  }
};

module.exports = { reviewApprovalMethods };
