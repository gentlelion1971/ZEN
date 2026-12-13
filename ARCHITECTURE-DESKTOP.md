# Desktop architecture contract

The portable agent core owns intent, tasks, memory, skill selection and final results. Platform adapters own operating-system operations. Model adapters own inference and normalized outputs. No adapter may infer the user's intent from keywords or rewrite the execution plan.

```
Orchestrator (LLM, context and skill selection)
  -> Native capability broker
       -> Windows | Linux | macOS adapter
       -> Structured accessibility (UIA | AT-SPI | AX)
       -> Office/file backend (COM | LibreOffice | portable readers)
  -> Optional visual fallback
       -> model runtime lease (CUDA | MPS | CPU)
       -> grounding model (ShowUI | GUI-Owl | UI-TARS)
       -> native action adapter
  -> Observable result
  -> Optional result-only Validator
```

Native fast paths must not initialize GUI inference. Model weights are data, not plugins with code execution privileges. Use typed operations, scoped target identifiers, explicit errors on unsupported capabilities, cancellation, and truthful evidence of actual effects. Avoid destructive or external actions without proper authorization. OS-level permissions are granted by the user, never bypassed. The same tool names should behave consistently where capabilities exist; lack of backend support must be surfaced explicitly. macOS and Linux remain distinct systems: do not attempt to run Windows COM/PowerShell on them. Build and test the core plus each adapter on its target OS before claiming feature parity.
