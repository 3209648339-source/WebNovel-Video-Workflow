param([string]$Source = (Join-Path $PSScriptRoot 'assets/reignix-xinglan-source.png'))
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ge 6) {
  & (Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe') -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath -Source $Source
  if ($LASTEXITCODE -ne 0) { throw 'Windows icon export failed.' }
  return
}
# Deterministic export of user-selected artwork; original source remains untouched.
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
public static class ReignixIconExport {
 public static void Export(string source,string output,string previews) {
  using(var original=new Bitmap(source))
  using(var clean=new Bitmap(original.Width,original.Height,PixelFormat.Format32bppArgb)) {
   using(var g=Graphics.FromImage(clean)){g.CompositingMode=CompositingMode.SourceCopy;g.DrawImageUnscaled(original,0,0);}
   var data=clean.LockBits(new Rectangle(0,0,clean.Width,clean.Height),ImageLockMode.ReadWrite,PixelFormat.Format32bppArgb);
   var bytes=new byte[data.Stride*clean.Height];Marshal.Copy(data.Scan0,bytes,0,bytes.Length);
   int left=clean.Width,top=clean.Height,right=-1,bottom=-1;
   for(int y=0;y<clean.Height;y++)for(int x=0;x<clean.Width;x++) {
    int i=y*data.Stride+x*4,a=bytes[i+3];
    if(a<8){bytes[i]=bytes[i+1]=bytes[i+2]=bytes[i+3]=0;continue;}
    if(a>=16){left=Math.Min(left,x);right=Math.Max(right,x);top=Math.Min(top,y);bottom=Math.Max(bottom,y);}
   }
   Marshal.Copy(bytes,0,data.Scan0,bytes.Length);clean.UnlockBits(data);
   if(right<left||bottom<top)throw new InvalidDataException("Selected icon is empty.");
   var bounds=Rectangle.FromLTRB(Math.Max(0,left-3),Math.Max(0,top-3),Math.Min(clean.Width,right+4),Math.Min(clean.Height,bottom+4));
   Directory.CreateDirectory(output);Directory.CreateDirectory(previews);
   int[] sizes={16,20,24,32,40,48,64,128,256,512};var frames=new byte[sizes.Length-1][];
   for(int k=0;k<sizes.Length;k++) {
    int size=sizes[k];using(var icon=new Bitmap(size,size,PixelFormat.Format32bppArgb)) {
     using(var g=Graphics.FromImage(icon)) {
      g.Clear(Color.Transparent);g.CompositingMode=CompositingMode.SourceCopy;g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.PixelOffsetMode=PixelOffsetMode.HighQuality;g.SmoothingMode=SmoothingMode.HighQuality;
      double scale=size*0.90/Math.Max(bounds.Width,bounds.Height);float w=(float)(bounds.Width*scale),h=(float)(bounds.Height*scale);
      using(var attrs=new ImageAttributes()){attrs.SetWrapMode(WrapMode.TileFlipXY);g.DrawImage(clean,Rectangle.Round(new RectangleF((size-w)/2,(size-h)/2,w,h)),bounds.X,bounds.Y,bounds.Width,bounds.Height,GraphicsUnit.Pixel,attrs);}
     }
     icon.Save(Path.Combine(previews,"icon-"+size+".png"),ImageFormat.Png);
     if(size==512)icon.Save(Path.Combine(output,"icon.png"),ImageFormat.Png);
     else using(var ms=new MemoryStream()){icon.Save(ms,ImageFormat.Png);frames[k]=ms.ToArray();}
    }
   }
   using(var stream=File.Create(Path.Combine(output,"icon.ico")))using(var writer=new BinaryWriter(stream)) {
    writer.Write((ushort)0);writer.Write((ushort)1);writer.Write((ushort)frames.Length);uint offset=(uint)(6+16*frames.Length);
    for(int k=0;k<frames.Length;k++){int size=sizes[k];writer.Write((byte)(size==256?0:size));writer.Write((byte)(size==256?0:size));writer.Write((byte)0);writer.Write((byte)0);writer.Write((ushort)1);writer.Write((ushort)32);writer.Write((uint)frames[k].Length);writer.Write(offset);offset+=(uint)frames[k].Length;}
    foreach(var frame in frames)writer.Write(frame);
   }
  }
 }
}
"@
$assetDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../app/ui/assets'))
$pathsJson = & node (Join-Path $PSScriptRoot '../scripts/project-paths.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve artifact directory.' }
$paths = $pathsJson | ConvertFrom-Json
$previewDir = Join-Path $paths.artifactRoot 'icon-exports'
[ReignixIconExport]::Export([IO.Path]::GetFullPath($Source),$assetDir,$previewDir)
Write-Output 'REIGNIX: transparent 512px PNG and 9-size ICO exported from approved Xinglan artwork.'
