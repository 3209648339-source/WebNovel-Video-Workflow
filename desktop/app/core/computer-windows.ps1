$ErrorActionPreference='Stop'
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName WindowsBase
  $payload=[Console]::In.ReadToEnd() | ConvertFrom-Json
  $root=[System.Windows.Automation.AutomationElement]::RootElement
  # PowerShell does not register the framework's client-side proxies by
  # default. Standard Win32/WinForms controls otherwise appear as empty panes.
  $providerAssembly=[Reflection.Assembly]::Load('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
  $providerTable=$providerAssembly.GetType('UIAutomationClientsideProviders.UIAutomationClientSideProviders').GetField('ClientSideProviderDescriptionTable').GetValue($null)
  [System.Windows.Automation.ClientSettings]::RegisterClientSideProviders($providerTable)
  if($payload.action -eq 'observe' -and -not $payload.windowId){
    $windows=@()
    foreach($item in $root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)){
      try { $c=$item.Current
        if($c.NativeWindowHandle -and -not $c.IsOffscreen -and $c.Name -and $c.ProcessId -ne $payload.excludeProcessId){
          $windows+=@{windowId=[string]$c.NativeWindowHandle;title=$c.Name;processId=$c.ProcessId}
        }
      } catch {}
    }
    @{windows=@($windows | Select-Object -First 60);notice='选择窗口后再次观察，取得当前可操作控件。'} | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }
  $handle=[long]0
  if(-not [long]::TryParse([string]$payload.windowId,[ref]$handle) -or $handle -eq 0){throw '窗口标识无效，请重新观察。'}
  $window=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$handle)
  $wc=$window.Current
  if($wc.ProcessId -eq $payload.excludeProcessId){throw '不能通过电脑操作控制 REIGNIX 自身的权限或批准界面。'}
  $items=$window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  if($payload.action -eq 'observe'){
    $controls=@();$visited=0
    foreach($item in $items){
      if($visited++ -ge 800 -or $controls.Count -ge 160){break}
      try {
        $c=$item.Current
        if($c.IsOffscreen -or $c.IsPassword){continue}
        $rectangle=@($c.BoundingRectangle.X,$c.BoundingRectangle.Y,$c.BoundingRectangle.Width,$c.BoundingRectangle.Height)
        if(@($rectangle | Where-Object {[double]::IsInfinity($_) -or [double]::IsNaN($_)}).Count -gt 0){continue}
        $patterns=@($item.GetSupportedPatterns() | ForEach-Object {$_.ProgrammaticName})
        $id=($item.GetRuntimeId() -join '.')
        $name=$c.Name;if($name.Length -gt 500){$name=$name.Substring(0,500)}
        $controls+=@{id=$id;name=$name;automationId=$c.AutomationId;type=$c.ControlType.ProgrammaticName;enabled=$c.IsEnabled;offscreen=$c.IsOffscreen;password=$c.IsPassword;patterns=$patterns;rectangle=$rectangle}
      } catch {}
    }
    @{windowId=[string]$wc.NativeWindowHandle;processId=$wc.ProcessId;title=$wc.Name;controls=$controls;truncated=($visited -lt $items.Count)} | ConvertTo-Json -Depth 8 -Compress
    exit 0
  }
  if($payload.action -ne 'input' -or $wc.ProcessId -ne $payload.processId){throw '窗口已变化，未操作。'}
  $target=$null
  foreach($item in $items){try {if(($item.GetRuntimeId() -join '.') -eq $payload.control.id){$target=$item;break}}catch{}}
  if($null -eq $target){throw '控件已变化，请重新观察。'}
  $c=$target.Current
  if($c.IsOffscreen -or -not $c.IsEnabled -or $c.IsPassword -or $c.Name -ne $payload.control.name -or $c.AutomationId -ne $payload.control.automationId -or $c.ControlType.ProgrammaticName -ne $payload.control.type){throw '控件状态已变化，未操作。'}
  switch($payload.operation){
    'focus' {$target.SetFocus()}
    'invoke' {$pattern=$target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$pattern.Invoke()}
    'setValue' {$pattern=$target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);if($pattern.Current.IsReadOnly){throw '控件只读。'};$pattern.SetValue([string]$payload.text)}
    default {throw '不支持这个控件操作。'}
  }
  @{performed=$true;windowId=[string]$wc.NativeWindowHandle;controlId=$payload.control.id;operation=$payload.operation;notice='操作已提交，请重新观察窗口核对结果。'} | ConvertTo-Json -Compress
} catch {
  @{error=$_.Exception.Message;code='COMPUTER_WINDOW_CHANGED'} | ConvertTo-Json -Compress
}
